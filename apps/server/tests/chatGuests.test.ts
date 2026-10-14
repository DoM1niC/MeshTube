import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Gäste-Chat: Zuschauer ohne Konto schreiben mit selbst gewähltem Namen mit —
// nur solange der Streamer es im Dashboard eingeschaltet hat, und nur wo Gäste
// den Stream sehen dürfen. Über den echten WebSocket, Netzadressen kommen per
// X-Forwarded-For (die App vertraut dem Proxy).

type TestSocket = Awaited<ReturnType<FastifyInstance['injectWS']>>;
type Msg = Record<string, unknown> & { type: string };

let app: FastifyInstance;
let chat: typeof import('../src/services/chat.js');
let live: typeof import('../src/services/liveStreams.js');
let settingsSvc: typeof import('../src/services/settings.js');

let streamer: { id: string; cookie: string };
let viewer: { id: string; cookie: string };
let channelId: string;
let handle: string;
let streamId: string;
const sockets: TestSocket[] = [];

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

function collector() {
  const inbox: Msg[] = [];
  const waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  return {
    attach(ws: TestSocket) {
      ws.on('message', (data: unknown) => {
        const msg = JSON.parse(String(data)) as Msg;
        const index = waiters.findIndex((w) => w.pred(msg));
        if (index >= 0) waiters.splice(index, 1)[0]!.resolve(msg);
        else inbox.push(msg);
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
  };
}

// Tests trennen mit terminate() statt close() — siehe cast.test.ts.
async function connect(options: { cookie?: string; ip?: string } = {}) {
  const c = collector();
  const headers: Record<string, string> = { 'x-forwarded-for': options.ip ?? '198.51.100.1' };
  if (options.cookie) headers.cookie = options.cookie;
  const ws = await app.injectWS(
    `/api/v1/chat/${streamId}`,
    { headers },
    { onInit: (socket) => c.attach(socket as unknown as TestSocket) },
  );
  sockets.push(ws);
  const send = (payload: unknown) => ws.send(JSON.stringify(payload));
  const welcome = await c.next((m) => m.type === 'welcome');
  return { ws, send, welcome, ...c };
}

type Conn = Awaited<ReturnType<typeof connect>>;

/** Als Gast beitreten; liefert das `guest`- oder das `error`-Ereignis. */
async function join(conn: Conn, name: string, token: string | null = null) {
  conn.send({ type: 'guest', name, token });
  return conn.next((m) => m.type === 'guest' || m.type === 'error');
}

async function patchStream(payload: Record<string, unknown>) {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/v1/live/studio/${channelId}`,
    headers: { cookie: streamer.cookie },
    payload,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as { anonymousChat: boolean };
}

beforeAll(async () => {
  app = await createTestApp();
  chat = await import('../src/services/chat.js');
  live = await import('../src/services/liveStreams.js');
  settingsSvc = await import('../src/services/settings.js');

  await register('admin@guests.test', 'Admin'); // erster = Admin
  streamer = await register('streamer@guests.test', 'Streamerin');
  viewer = await register('viewer@guests.test', 'Zuschauer');
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: streamer.cookie },
  });
  channelId = mine.json()[0].id;
  handle = mine.json()[0].handle;
  await settingsSvc.updateSettings({ livestreamingEnabled: true, livestreamPermission: 'all' });
  streamId = (await live.ensureStream(channelId)).id;
});

afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await app.close();
});

describe('Gäste-Chat', () => {
  let guestUserId = '';
  let guestToken = '';

  it('ist ausgeschaltet, bis der Streamer ihn einschaltet', async () => {
    const anon = await connect();
    expect(anon.welcome.anonymousChat).toBe(false);
    const res = await join(anon, 'Anna');
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('ausgeschaltet');
    anon.send({ type: 'send', text: 'hallo' });
    expect(String((await anon.next((m) => m.type === 'error')).message)).toContain('Melde dich an');
  });

  it('Einschalten erreicht offene Chats sofort; der Gast schreibt mit seinem Namen', async () => {
    const anon = await connect();
    const host = await connect({ cookie: streamer.cookie });
    expect((await patchStream({ anonymousChat: true })).anonymousChat).toBe(true);
    expect((await anon.next((m) => m.type === 'settings')).anonymousChat).toBe(true);

    const joined = await join(anon, '  Gast   Anna ');
    expect(joined.type).toBe('guest');
    expect(joined.name).toBe('Gast Anna'); // Leerzeichen zusammengefasst
    expect(String(joined.userId)).toMatch(/^guest:/);
    expect(String(joined.token)).toMatch(/^mtg_/);
    guestUserId = String(joined.userId);
    guestToken = String(joined.token);

    anon.send({ type: 'send', text: 'Hallo als Gast!' });
    const seen = await host.next((m) => m.type === 'message');
    expect(seen.message).toMatchObject({
      userId: guestUserId,
      displayName: 'Gast Anna',
      role: 'guest',
      text: 'Hallo als Gast!',
    });
    // Reagieren und Flüstern bleiben Konten vorbehalten
    anon.send({ type: 'whisper', toUserId: streamer.id, text: 'psst' });
    expect(String((await anon.next((m) => m.type === 'error')).message)).toContain('Melde dich an');
  });

  it('der gemerkte Token setzt denselben Gast fort — auch umbenannt', async () => {
    const anon = await connect();
    expect(anon.welcome.anonymousChat).toBe(true);
    const joined = await join(anon, 'Anna B', guestToken);
    expect(joined).toMatchObject({ type: 'guest', userId: guestUserId, name: 'Anna B' });
    expect(joined.token).toBeNull(); // nur bei Neuausstellung

    // Der Verlauf zeigt die alte Nachricht unter dem Namen von damals
    const fresh = await connect();
    const history = (await fresh.next((m) => m.type === 'history')) as Msg & {
      messages: { userId: string; displayName: string; role: string }[];
    };
    const mine = history.messages.find((m) => m.userId === guestUserId);
    expect(mine).toMatchObject({ displayName: 'Gast Anna', role: 'guest' });
  });

  it('lehnt ungültige und reservierte Namen ab', async () => {
    const anon = await connect({ ip: '198.51.100.20' });
    for (const name of ['A', 'An​na', 'x'.repeat(31), 'Streamerin', `@${handle}`]) {
      const res = await join(anon, name);
      expect(res.type, name).toBe('error');
    }
  });

  it('Bann trifft den Gast und sein Netz — aber keine angemeldeten Nutzer von dort', async () => {
    const host = await connect({ cookie: streamer.cookie });
    const anon = await connect();
    expect((await join(anon, 'Anna B', guestToken)).type).toBe('guest');

    host.send({ type: 'ban', userId: guestUserId });
    expect((await anon.next((m) => m.type === 'purge')).userId).toBe(guestUserId);
    expect((await anon.next((m) => m.type === 'system')).target).toBe('Anna B');

    anon.send({ type: 'send', text: 'bin ich noch da?' });
    expect(String((await anon.next((m) => m.type === 'error')).message)).toContain('gebannt');

    // Neue Identität aus demselben Netz: gar nicht erst angelegt
    const again = await connect();
    expect(String((await join(again, 'Neue Anna')).message)).toContain('gebannt');
    const restrictions = await chat.listRestrictions(channelId);
    expect(restrictions.find((r) => r.userId === guestUserId)).toMatchObject({
      displayName: 'Anna B',
      guest: true,
      type: 'ban',
    });

    // Ein Konto aus demselben Netz schreibt weiter
    const member = await connect({ cookie: viewer.cookie });
    member.send({ type: 'send', text: 'Ich darf' });
    expect((await host.next((m) => m.type === 'message')).message).toMatchObject({
      userId: viewer.id,
      role: 'user',
    });

    // Entsperren über REST (Studio-Liste) gibt Gast und Netz wieder frei
    const unban = await app.inject({
      method: 'POST',
      url: `/api/v1/chat/${streamId}/mod/unban`,
      headers: { cookie: streamer.cookie },
      payload: { userId: guestUserId },
    });
    expect(unban.statusCode).toBe(200);
    expect((await join(again, 'Neue Anna')).type).toBe('guest');
  });

  it('Gast-Bann im selben /64: auch andere Adressen dort sind gesperrt', async () => {
    const host = await connect({ cookie: streamer.cookie });
    const first = await connect({ ip: '2001:db8:aa:bb::1' });
    const joined = await join(first, 'Carla');
    host.send({ type: 'timeout', userId: joined.userId, duration: 60 });
    await first.next((m) => m.type === 'purge');
    const neighbour = await connect({ ip: '2001:db8:aa:bb:ffff::2' });
    expect(String((await join(neighbour, 'Dora')).message)).toContain('Timeout');
    const elsewhere = await connect({ ip: '2001:db8:aa:cc::1' });
    expect((await join(elsewhere, 'Dora')).type).toBe('guest');
  });

  it('Abschalten wirkt sofort, auch auf schon beigetretene Gäste', async () => {
    const anon = await connect({ ip: '198.51.100.30' });
    expect((await join(anon, 'Emil')).type).toBe('guest');
    await patchStream({ anonymousChat: false });
    expect((await anon.next((m) => m.type === 'settings')).anonymousChat).toBe(false);
    anon.send({ type: 'send', text: 'noch da?' });
    expect(String((await anon.next((m) => m.type === 'error')).message)).toContain('ausgeschaltet');
  });

  it('„Nur angemeldete Nutzer" schließt Gäste aus, auch wenn eingeschaltet', async () => {
    await patchStream({ anonymousChat: true, access: 'registered' });
    const anon = await connect({ ip: '198.51.100.40' });
    expect(String((await join(anon, 'Fritz')).message)).toContain('Gäste nicht');
    await patchStream({ access: 'inherit' });
    expect((await join(anon, 'Fritz')).type).toBe('guest');
  });

  it('begrenzt neue Gast-Identitäten je Netz', async () => {
    const anon = await connect({ ip: '203.0.113.7' });
    for (let i = 0; i < 5; i++) expect((await join(anon, `Gast ${i}`)).type).toBe('guest');
    expect(String((await join(anon, 'Gast 6')).message)).toContain('Zu viele');
  });
});

// Nicht gastspezifisch, aber hier steht die WebSocket-Ausrüstung
describe('Chat-Verbindung', () => {
  /**
   * Hält die Datenbank kurz an: Während einer Transaktion warten alle anderen
   * Anweisungen (db/index.ts). Der Chat-Handler steckt dann beim Laden des
   * Streams fest, während die Verbindung schon steht — genau das Fenster, in
   * dem sonst Nachrichten und Abbrüche verloren gingen.
   */
  async function whileDbBusy(during: () => Promise<void>) {
    const { db } = await import('../src/db/index.js');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = db.transaction(async () => {
      await gate;
    });
    try {
      await during();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      release();
      await held;
    }
  }

  // Ohne Cookie fragt der Auth-Hook die DB nicht ab — das Upgrade läuft durch
  const openAnonymous = async (c: ReturnType<typeof collector>, ip: string) =>
    app.injectWS(
      `/api/v1/chat/${streamId}`,
      { headers: { 'x-forwarded-for': ip } },
      { onInit: (socket) => c.attach(socket as unknown as TestSocket) },
    );

  it('beantwortet Nachrichten, die während der Vorbereitung ankommen', async () => {
    const c = collector();
    await whileDbBusy(async () => {
      const ws = await openAnonymous(c, '198.51.100.40');
      sockets.push(ws);
      ws.send(JSON.stringify({ type: 'guest', name: 'Frühchen' }));
    });
    await c.next((m) => m.type === 'welcome');
    const reply = await c.next((m) => m.type === 'guest' || m.type === 'error');
    expect(['guest', 'error']).toContain(reply.type);
  });

  it('wer während der Vorbereitung trennt, bleibt nicht als Geist im Hub', async () => {
    const before = (await app.chatHub.presence(streamId)).total;
    await whileDbBusy(async () => {
      const ws = await openAnonymous(collector(), '198.51.100.42');
      ws.terminate();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await app.chatHub.presence(streamId)).total).toBe(before);
  });

  it('meldet beim Beitritt nur die Teilnehmerzahl, nicht die ganze Liste', async () => {
    const conn = await connect({ cookie: viewer.cookie, ip: '198.51.100.41' });
    const count = await conn.next((m) => m.type === 'member_count');
    expect(typeof count.total).toBe('number');
    // Die Liste kommt erst auf Anfrage
    conn.send({ type: 'members' });
    const list = await conn.next((m) => m.type === 'members');
    expect(Array.isArray(list.members)).toBe(true);
  });
});

describe('Netzadresse', () => {
  it('fasst IPv6 als /64 zusammen und liest IPv4-gemappte Adressen als IPv4', async () => {
    const { networkOf } = await import('../src/lib/networkHash.js');
    expect(networkOf('2001:db8:1:2::10')).toBe(networkOf('2001:0db8:0001:0002:ffff:1:2:3'));
    expect(networkOf('2001:db8:1:2::10')).not.toBe(networkOf('2001:db8:1:3::10'));
    expect(networkOf('::ffff:192.0.2.5')).toBe('192.0.2.5');
    expect(networkOf('192.0.2.5')).toBe('192.0.2.5');
  });
});

describe('Aufbewahrung', () => {
  it('räumt lange abwesende Gäste weg — gebannte bleiben, Nachrichten behalten den Namen', async () => {
    const { runRetention, CHAT_GUEST_TTL_MS } = await import('../src/services/retention.js');
    const { db } = await import('../src/db/index.js');
    const { chatGuests, chatMessages } = await import('../src/db/schema.js');
    const { isNotNull } = await import('drizzle-orm');

    const guests = await db.select().from(chatGuests).all();
    const banned = guests[0]!;
    await chat.setRestriction(channelId, `guest:${banned.id}`, 'ban', null, streamer.id, null);
    // Der Timeout von „Carla" ist zum Prüfzeitpunkt längst abgelaufen — er hält sie nicht
    const result = await runRetention(undefined, Date.now() + CHAT_GUEST_TTL_MS + 60_000);
    expect(result.chatGuests).toBe(guests.length - 1);
    const left = await db.select({ id: chatGuests.id }).from(chatGuests).all();
    expect(left.map((g) => g.id)).toEqual([banned.id]);
    // Die Nachricht von „Gast Anna" steht weiter mit Namen im Verlauf
    const named = await db
      .select({ name: chatMessages.guestName })
      .from(chatMessages)
      .where(isNotNull(chatMessages.guestName))
      .all();
    expect(named.map((m) => m.name)).toContain('Gast Anna');
  });
});
