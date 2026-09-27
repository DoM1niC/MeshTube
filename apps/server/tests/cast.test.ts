import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// „Auf dem Fernseher abspielen": Fernseher registrieren, per Code koppeln,
// über WebSockets Befehle zustellen und den Zustand mit den Rechten des
// jeweiligen Handys zurückmelden.

type TestSocket = Awaited<ReturnType<FastifyInstance['injectWS']>>;
type Msg = Record<string, unknown> & { type: string };

let app: FastifyInstance;
let owner: { id: string; cookie: string };
let guest: { id: string; cookie: string };
let stranger: { id: string; cookie: string };
let publicVideoId: string;
let privateVideoId: string;

async function register(email: string, name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

async function makeVideo(cookie: string, title: string, visibility: 'public' | 'private') {
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  const channelId = mine.json()[0].id as string;
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      visibility,
      publishedAt: Date.now(),
      durationSeconds: 300,
      hlsPath: `videos/${id}/hls/master.m3u8`,
    })
    .where(eq(videos.id, id));
  return id;
}

async function registerScreen(name = 'Wohnzimmer') {
  const res = await app.inject({ method: 'POST', url: '/api/v1/cast/screens', payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json() as { screenId: string; secret: string; name: string };
}

/** Sammelt Nachrichten ab dem ersten Byte und wartet gezielt auf eine bestimmte. */
function collector() {
  const inbox: Msg[] = [];
  const waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  let closeInfo: { code: number; reason: string } | null = null;
  const closeWaiters: ((info: { code: number; reason: string }) => void)[] = [];
  return {
    inbox,
    attach(ws: TestSocket) {
      ws.on('message', (data: unknown) => {
        const msg = JSON.parse(String(data)) as Msg;
        const index = waiters.findIndex((w) => w.pred(msg));
        if (index >= 0) waiters.splice(index, 1)[0]!.resolve(msg);
        else inbox.push(msg);
      });
      ws.on('close', (code: number, reason: Buffer) => {
        closeInfo = { code, reason: reason.toString() };
        for (const resolve of closeWaiters.splice(0)) resolve(closeInfo);
      });
    },
    next(pred: (m: Msg) => boolean, timeoutMs = 3000): Promise<Msg> {
      const index = inbox.findIndex(pred);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]!);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Keine passende Nachricht — offen: ${JSON.stringify(inbox)}`)),
          timeoutMs,
        );
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      });
    },
    closed(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
      if (closeInfo) return Promise.resolve(closeInfo);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Socket blieb offen')), timeoutMs);
        closeWaiters.push((info) => {
          clearTimeout(timer);
          resolve(info);
        });
      });
    },
  };
}

// Hinweis: Tests trennen mit terminate() statt close(). injectWS verbindet über
// einen In-Memory-Stream, der den Schließ-Handshake nicht zu Ende führt — der
// Server sähe das close() erst nach dem 30-s-Timeout der ws-Bibliothek.
async function connect(path: string, cookie?: string) {
  const c = collector();
  const ws = await app.injectWS(path, cookie ? { headers: { cookie } } : {}, {
    onInit: (socket) => c.attach(socket as unknown as TestSocket),
  });
  const send = (payload: unknown) => ws.send(JSON.stringify(payload));
  return { ws, send, ...c };
}

async function connectScreen(screen: { screenId: string; secret: string }, cookie?: string) {
  const conn = await connect('/api/v1/cast/screen', cookie);
  conn.send({ type: 'hello', screenId: screen.screenId, secret: screen.secret });
  const welcome = await conn.next((m) => m.type === 'welcome' || m.type === 'error');
  expect(welcome.type).toBe('welcome');
  return conn;
}

async function linkGuest(screen: { screenId: string; secret: string }, cookie: string) {
  const codeRes = await app.inject({
    method: 'POST',
    url: '/api/v1/cast/screen/link-code',
    payload: { screenId: screen.screenId, secret: screen.secret },
  });
  expect(codeRes.statusCode).toBe(201);
  const { code } = codeRes.json() as { code: string };
  const confirm = await app.inject({
    method: 'POST',
    url: `/api/v1/cast/link-codes/${code}/confirm`,
    headers: { cookie },
  });
  expect(confirm.statusCode).toBe(200);
  return code;
}

function report(item: { kind: 'video'; id: string } | null, status = 'playing') {
  return {
    status,
    item,
    currentTime: 12,
    duration: 300,
    volume: 0.8,
    muted: false,
    queue: [],
    canSeek: true,
    canNext: false,
    canPrevious: false,
    error: null,
  };
}

beforeAll(async () => {
  app = await createTestApp();
  await app.ready();
  owner = await register('tv-owner@example.com', 'Besitzer'); // erster = Admin
  guest = await register('tv-guest@example.com', 'Gast');
  stranger = await register('tv-stranger@example.com', 'Fremd');
  publicVideoId = await makeVideo(owner.cookie, 'Oeffentliches Video', 'public');
  privateVideoId = await makeVideo(owner.cookie, 'Geheimes Video', 'private');
});

afterAll(async () => {
  await app.close();
});

describe('Fernseher registrieren', () => {
  it('liefert ID + Geheimnis; ein falsches Geheimnis wird abgewiesen', async () => {
    const screen = await registerScreen('Küche');
    expect(screen.name).toBe('Küche');
    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/info',
      payload: { screenId: screen.screenId, secret: screen.secret },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ screen: { name: 'Küche' }, account: null, links: [] });

    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/info',
      payload: { screenId: screen.screenId, secret: 'falsch' },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('UNKNOWN_SCREEN');
  });

  it('Umbenennen am Fernseher', async () => {
    const screen = await registerScreen('Alt');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/rename',
      payload: { screenId: screen.screenId, secret: screen.secret, name: '  Schlafzimmer ' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().screen.name).toBe('Schlafzimmer');
  });

  it('WebSocket ohne gültiges hello wird geschlossen', async () => {
    const conn = await connect('/api/v1/cast/screen');
    conn.send({ type: 'hello', screenId: 'gibt-es-nicht', secret: 'x' });
    const err = await conn.next((m) => m.type === 'error');
    expect(err.code).toBe('UNKNOWN_SCREEN');
    expect((await conn.closed()).code).toBe(4401);
  });
});

describe('Koppeln per Code', () => {
  it('Code einlösen koppelt das Konto — genau einmal', async () => {
    const screen = await registerScreen('Wohnzimmer');
    const codeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/link-code',
      payload: { screenId: screen.screenId, secret: screen.secret },
    });
    const body = codeRes.json() as {
      code: string;
      verificationUrl: string;
      verificationUrlComplete: string;
    };
    expect(body.code).toMatch(/^\d{4}-\d{4}$/);
    expect(body.verificationUrlComplete).toBe(`${body.verificationUrl}?code=${body.code}`);

    // Nur angemeldet
    const anon = await app.inject({ method: 'GET', url: `/api/v1/cast/link-codes/${body.code}` });
    expect(anon.statusCode).toBe(401);

    // Eingabe tolerant (Leerzeichen statt Bindestrich)
    const lookup = await app.inject({
      method: 'GET',
      url: `/api/v1/cast/link-codes/${encodeURIComponent(body.code.replace('-', ' '))}`,
      headers: { cookie: guest.cookie },
    });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toMatchObject({ code: body.code, screen: { name: 'Wohnzimmer' } });

    const confirm = await app.inject({
      method: 'POST',
      url: `/api/v1/cast/link-codes/${body.code}/confirm`,
      headers: { cookie: guest.cookie },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().screen).toMatchObject({ name: 'Wohnzimmer', relation: 'linked' });

    // Verbraucht — ein zweites Konto kommt damit nicht mehr rein
    const again = await app.inject({
      method: 'POST',
      url: `/api/v1/cast/link-codes/${body.code}/confirm`,
      headers: { cookie: stranger.cookie },
    });
    expect(again.statusCode).toBe(404);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/screens',
      headers: { cookie: guest.cookie },
    });
    expect(list.json().items).toContainEqual(
      expect.objectContaining({ id: screen.screenId, relation: 'linked', online: false }),
    );
    const strangerList = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/screens',
      headers: { cookie: stranger.cookie },
    });
    expect(strangerList.json().items).toEqual([]);

    // Der Fernseher sieht das gekoppelte Konto
    const info = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/info',
      payload: { screenId: screen.screenId, secret: screen.secret },
    });
    expect(info.json().links).toEqual([expect.objectContaining({ id: guest.id, name: 'Gast' })]);
  });

  it('Unbekannte Codes sind 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/link-codes/0000-0000',
      headers: { cookie: guest.cookie },
    });
    expect(res.statusCode).toBe(404);
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/link-codes/abc',
      headers: { cookie: guest.cookie },
    });
    expect(invalid.statusCode).toBe(404);
  });
});

describe('Fernbedienung über WebSocket', () => {
  it('eigenes Konto sieht den angemeldeten Fernseher automatisch (online)', async () => {
    const screen = await registerScreen('Owner-TV');
    const tv = await connectScreen(screen, owner.cookie);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/screens',
      headers: { cookie: owner.cookie },
    });
    expect(list.json().items[0]).toMatchObject({
      id: screen.screenId,
      relation: 'account',
      online: true,
    });
    tv.ws.terminate();
  });

  it('Befehl → Fernseher, Zustand → Handy (mit aufgelöstem Titel)', async () => {
    const screen = await registerScreen('Befehle');
    await linkGuest(screen, guest.cookie);
    const tv = await connectScreen(screen);

    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    const welcome = await phone.next((m) => m.type === 'welcome');
    expect(welcome).toMatchObject({ online: true, state: null, screen: { name: 'Befehle' } });

    // Der Fernseher erfährt, wer ihn steuert
    const joined = await tv.next((m) => m.type === 'controller');
    expect(joined).toMatchObject({ event: 'joined', user: { id: guest.id, name: 'Gast' } });

    phone.send({
      type: 'command',
      command: { action: 'load', item: { kind: 'video', id: publicVideoId }, startAt: 30 },
    });
    const command = await tv.next((m) => m.type === 'command');
    expect(command).toMatchObject({
      command: {
        action: 'load',
        startAt: 30,
        item: { kind: 'video', id: publicVideoId, title: 'Oeffentliches Video', isShort: false },
      },
      from: { id: guest.id },
    });

    // Aus einer Liste gestartet: der Fernseher bekommt sie mit (und lädt sie selbst)
    phone.send({
      type: 'command',
      command: {
        action: 'load',
        item: { kind: 'video', id: publicVideoId },
        list: 'list=abc-123',
      },
    });
    expect((await tv.next((m) => m.type === 'command')).command).toMatchObject({
      action: 'load',
      list: 'list=abc-123',
      item: { id: publicVideoId },
    });

    phone.send({ type: 'command', command: { action: 'pause' } });
    expect((await tv.next((m) => m.type === 'command')).command).toEqual({ action: 'pause' });

    // Unsinn wird abgewiesen, nicht weitergereicht
    phone.send({ type: 'command', command: { action: 'seek', time: -5 } });
    expect((await phone.next((m) => m.type === 'error')).code).toBe('INVALID_COMMAND');

    tv.send({ type: 'state', state: report({ kind: 'video', id: publicVideoId }) });
    const state = await phone.next((m) => m.type === 'state');
    expect(state.state).toMatchObject({
      status: 'playing',
      item: { id: publicVideoId, title: 'Oeffentliches Video' },
    });

    // Neu verbundenes Handy bekommt den letzten Zustand gleich mit
    const second = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    const welcome2 = await second.next((m) => m.type === 'welcome');
    expect((welcome2.state as { item: { id: string } }).item.id).toBe(publicVideoId);

    second.ws.terminate();
    phone.ws.terminate();
    const left = await tv.next((m) => m.type === 'controller' && m.event === 'left');
    expect(left).toMatchObject({ user: { id: guest.id } });
    tv.ws.terminate();
  });

  it('private Videos des Fernseher-Kontos bleiben für gekoppelte Gäste verborgen', async () => {
    const screen = await registerScreen('Privat');
    await linkGuest(screen, guest.cookie);
    const tv = await connectScreen(screen, owner.cookie);
    const ownerPhone = await connect(`/api/v1/cast/remote/${screen.screenId}`, owner.cookie);
    await ownerPhone.next((m) => m.type === 'welcome');
    const guestPhone = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    await guestPhone.next((m) => m.type === 'welcome');

    // Gast darf das private Video nicht starten — der Fernseher erfährt nichts
    guestPhone.send({
      type: 'command',
      command: { action: 'load', item: { kind: 'video', id: privateVideoId } },
    });
    expect((await guestPhone.next((m) => m.type === 'error')).code).toBe('NOT_AVAILABLE');

    tv.send({ type: 'state', state: report({ kind: 'video', id: privateVideoId }) });
    const ownerState = await ownerPhone.next((m) => m.type === 'state');
    expect(ownerState.state).toMatchObject({ item: { title: 'Geheimes Video' } });
    const guestState = await guestPhone.next((m) => m.type === 'state');
    expect(guestState.state).toMatchObject({
      item: { id: privateVideoId, title: '', restricted: true },
    });

    ownerPhone.ws.terminate();
    guestPhone.ws.terminate();
    tv.ws.terminate();
  });

  it('fremde Konten dürfen nicht steuern', async () => {
    const screen = await registerScreen('Gesperrt');
    const tv = await connectScreen(screen, owner.cookie);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, stranger.cookie);
    expect((await phone.next((m) => m.type === 'error')).code).toBe('NOT_FOUND');
    expect((await phone.closed()).code).toBe(4404);
    const anon = await connect(`/api/v1/cast/remote/${screen.screenId}`);
    expect((await anon.closed()).code).toBe(4401);
    tv.ws.terminate();
  });

  it('Fernseher offline → Befehl wird mit SCREEN_OFFLINE beantwortet', async () => {
    const screen = await registerScreen('Aus');
    await linkGuest(screen, guest.cookie);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    expect((await phone.next((m) => m.type === 'welcome')).online).toBe(false);
    phone.send({ type: 'command', command: { action: 'play' } });
    expect((await phone.next((m) => m.type === 'error')).code).toBe('SCREEN_OFFLINE');

    // Kommt der Fernseher dazu, erfährt das Handy es sofort
    const tv = await connectScreen(screen);
    expect(await phone.next((m) => m.type === 'presence')).toMatchObject({ online: true });
    tv.ws.terminate();
    expect(await phone.next((m) => m.type === 'presence')).toMatchObject({ online: false });
    phone.ws.terminate();
  });

  it('Warteschlange nimmt nur normale lokale Videos', async () => {
    const screen = await registerScreen('Queue');
    const tv = await connectScreen(screen, owner.cookie);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, owner.cookie);
    await phone.next((m) => m.type === 'welcome');
    phone.send({
      type: 'command',
      command: { action: 'enqueue', item: { kind: 'video', id: publicVideoId } },
    });
    expect(await tv.next((m) => m.type === 'command')).toMatchObject({
      command: { action: 'enqueue', item: { id: publicVideoId } },
    });
    phone.send({
      type: 'command',
      command: { action: 'enqueue', item: { kind: 'live', id: 'besitzer' } },
    });
    const err = await phone.next((m) => m.type === 'error');
    expect(['QUEUE_UNSUPPORTED', 'NOT_AVAILABLE']).toContain(err.code);
    phone.ws.terminate();
    tv.ws.terminate();
  });

  it('Kopplung lösen trennt offene Fernbedienungen sofort', async () => {
    const screen = await registerScreen('Trennen');
    await linkGuest(screen, guest.cookie);
    const tv = await connectScreen(screen);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    await phone.next((m) => m.type === 'welcome');

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/cast/screens/${screen.screenId}/link`,
      headers: { cookie: guest.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect((await phone.next((m) => m.type === 'error')).code).toBe('REVOKED');
    expect((await phone.closed()).code).toBe(4403);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/cast/screens',
      headers: { cookie: guest.cookie },
    });
    expect(list.json().items.map((s: { id: string }) => s.id)).not.toContain(screen.screenId);
    tv.ws.terminate();
  });

  it('Fernseher entfernt alle Kopplungen', async () => {
    const screen = await registerScreen('Hotel');
    await linkGuest(screen, guest.cookie);
    const tv = await connectScreen(screen);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, guest.cookie);
    await phone.next((m) => m.type === 'welcome');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/cast/screen/unlink',
      payload: { screenId: screen.screenId, secret: screen.secret },
    });
    expect(res.json()).toEqual({ removed: 1 });
    expect((await phone.closed()).code).toBe(4403);
    tv.ws.terminate();
  });

  it('Kontowechsel am Fernseher nimmt dem alten Konto das Steuerrecht', async () => {
    const screen = await registerScreen('Wechsel');
    const tv = await connectScreen(screen, owner.cookie);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, owner.cookie);
    await phone.next((m) => m.type === 'welcome');
    tv.ws.terminate();
    // Fernseher meldet sich ab und verbindet sich ohne Konto neu
    await connectScreen(screen);
    expect((await phone.next((m) => m.type === 'error')).code).toBe('REVOKED');
    expect((await phone.closed()).code).toBe(4403);
  });
});

describe('Aufräumen', () => {
  it('lange stille Fernseher ohne Kopplung verschwinden aus Liste und DB', async () => {
    const cast = await import('../src/services/cast.js');
    const { db } = await import('../src/db/index.js');
    const { castScreens } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const day = 24 * 3600 * 1000;
    const now = Date.now();

    // Mit dem Konto verbunden, aber seit 31 Tagen still → nicht mehr in der Auswahl
    const stale = await registerScreen('Alter Fernseher');
    await db
      .update(castScreens)
      .set({ userId: owner.id, lastSeenAt: now - 31 * day })
      .where(eq(castScreens.id, stale.screenId));
    const listed = await cast.listScreensForUser(owner.id, now);
    expect(listed.map((row) => row.screen.id)).not.toContain(stale.screenId);

    // Gekoppelt und ebenso still → bleibt (Kopplung ist eine bewusste Entscheidung)
    const linked = await registerScreen('Ferienwohnung');
    await linkGuest(linked, guest.cookie);
    await db
      .update(castScreens)
      .set({ lastSeenAt: now - 31 * day })
      .where(eq(castScreens.id, linked.screenId));

    await cast.cleanupCast(now);
    expect(await cast.findScreenById(stale.screenId)).toBeNull();
    expect(await cast.findScreenById(linked.screenId)).not.toBeNull();

    // Nach einem halben Jahr fällt auch der gekoppelte weg
    await db
      .update(castScreens)
      .set({ lastSeenAt: now - 181 * day })
      .where(eq(castScreens.id, linked.screenId));
    await cast.cleanupCast(now);
    expect(await cast.findScreenById(linked.screenId)).toBeNull();
  });

  it('abgelaufene Kopplungscodes werden geleert', async () => {
    const cast = await import('../src/services/cast.js');
    const screen = await registerScreen('Code-Ablauf');
    const { code } = await cast.createLinkCode(screen.screenId, Date.now() - 20 * 60 * 1000);
    expect(await cast.findScreenByLinkCode(code)).toBeNull();
    await cast.cleanupCast();
    expect((await cast.findScreenById(screen.screenId))?.linkCode).toBeNull();
  });
});

describe('Livestreams', () => {
  it('startet den Stream eines Kanals — nur mit eingeschaltetem Livestreaming', async () => {
    const settingsSvc = await import('../src/services/settings.js');
    await settingsSvc.updateSettings({ livestreamingEnabled: true, livestreamPermission: 'all' });
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: owner.cookie },
    });
    const handle = mine.json()[0].handle as string;

    const screen = await registerScreen('Live-TV');
    const tv = await connectScreen(screen, owner.cookie);
    const phone = await connect(`/api/v1/cast/remote/${screen.screenId}`, owner.cookie);
    await phone.next((m) => m.type === 'welcome');

    phone.send({
      type: 'command',
      command: { action: 'load', item: { kind: 'live', id: handle } },
    });
    const command = await tv.next((m) => m.type === 'command');
    expect(command).toMatchObject({
      command: { action: 'load', item: { kind: 'live', id: handle, isShort: false } },
    });

    await settingsSvc.updateSettings({ livestreamingEnabled: false });
    phone.send({
      type: 'command',
      command: { action: 'load', item: { kind: 'live', id: handle } },
    });
    expect((await phone.next((m) => m.type === 'error')).code).toBe('NOT_AVAILABLE');

    phone.ws.terminate();
    tv.ws.terminate();
  });
});
