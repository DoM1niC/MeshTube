import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Gemeinsam ansehen (Watch Party): starten, per Code beitreten, über den
// WebSocket steuern — der Server hält den Wiedergabestand und verteilt ihn.

type TestSocket = Awaited<ReturnType<FastifyInstance['injectWS']>>;
type Msg = Record<string, unknown> & { type: string };
type Playback = {
  kind: 'video' | 'remote';
  videoId: string;
  playing: boolean;
  position: number;
  at: number;
  rate: number;
  seq: number;
};

let app: FastifyInstance;
let host: { id: string; cookie: string };
let guest: { id: string; cookie: string };
let stranger: { id: string; cookie: string };
let videoA: string;
let videoB: string;
let shortId: string;
let privateOfHost: string;

async function register(email: string, name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

async function makeVideo(
  cookie: string,
  title: string,
  opts: { visibility?: 'public' | 'private'; isShort?: boolean } = {},
) {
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
      visibility: opts.visibility ?? 'public',
      isShort: opts.isShort ?? false,
      publishedAt: Date.now(),
      durationSeconds: 600,
      hlsPath: `videos/${id}/hls/master.m3u8`,
    })
    .where(eq(videos.id, id));
  return id;
}

/** Föderiertes Video (wie von PeerTube übernommen) samt Kanal-Actor. */
async function makeRemoteVideo(title: string, opts: { isShort?: boolean; hls?: boolean } = {}) {
  const { db } = await import('../src/db/index.js');
  const { remoteActors, remoteVideos } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const actorId = uuidv7();
  const id = uuidv7();
  await db.insert(remoteActors).values({
    id: actorId,
    uri: `https://peertube.test/video-channels/${actorId}`,
    type: 'Group',
    handle: `kanal-${actorId.slice(-6)}@peertube.test`,
    domain: 'peertube.test',
    name: 'PeerTube-Kanal',
    inboxUrl: 'https://peertube.test/inbox',
    createdAt: Date.now(),
  });
  await db.insert(remoteVideos).values({
    id,
    remoteActorId: actorId,
    uri: `https://peertube.test/videos/watch/${id}`,
    title,
    durationSeconds: opts.isShort ? 30 : 900,
    isShort: opts.isShort ?? false,
    thumbnailUrl: 'https://peertube.test/thumb.jpg',
    hlsUrl: opts.hls === false ? null : `https://peertube.test/hls/${id}/master.m3u8`,
    watchUrl: `https://peertube.test/w/${id}`,
    publishedAt: Date.now(),
    createdAt: Date.now(),
  });
  return id;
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
    /** Alles bisher Eingegangene verwerfen (z. B. Mitgliederlisten beim Verbinden). */
    drain() {
      inbox.splice(0);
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

// Tests trennen mit terminate() statt close() — siehe cast.test.ts.
async function connect(partyId: string, cookie: string) {
  const c = collector();
  const ws = await app.injectWS(
    `/api/v1/parties/${partyId}/ws`,
    { headers: { cookie } },
    {
      onInit: (socket) => c.attach(socket as unknown as TestSocket),
    },
  );
  const send = (payload: unknown) => ws.send(JSON.stringify(payload));
  return { ws, send, ...c };
}

async function connectMember(partyId: string, cookie: string) {
  const conn = await connect(partyId, cookie);
  const welcome = await conn.next((m) => m.type === 'welcome' || m.type === 'error');
  expect(welcome.type).toBe('welcome');
  return { ...conn, welcome };
}

async function startParty(
  videoId: string,
  position = 0,
  playing = false,
  kind: 'video' | 'remote' = 'video',
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/parties',
    headers: { cookie: host.cookie },
    payload: { kind, videoId, position, playing },
  });
  expect(res.statusCode).toBe(201);
  return res.json().party as { id: string; code: string; hostId: string; playback: Playback };
}

async function join(code: string, cookie: string) {
  return app.inject({ method: 'POST', url: `/api/v1/parties/join/${code}`, headers: { cookie } });
}

const isPlayback = (m: Msg) => m.type === 'playback';
const playbackOf = (m: Msg) => m.playback as Playback;

beforeAll(async () => {
  app = await createTestApp();
  await app.ready();
  host = await register('party-host@example.com', 'Gastgeber'); // erster = Admin
  guest = await register('party-guest@example.com', 'Gast');
  stranger = await register('party-stranger@example.com', 'Fremd');
  videoA = await makeVideo(host.cookie, 'Film A');
  videoB = await makeVideo(host.cookie, 'Film B');
  shortId = await makeVideo(host.cookie, 'Kurz', { isShort: true });
  privateOfHost = await makeVideo(host.cookie, 'Privat', { visibility: 'private' });
});

afterAll(async () => {
  await app.close();
});

describe('Watch Party — starten und beitreten', () => {
  it('startet am aktuellen Stand des Gastgebers', async () => {
    const party = await startParty(videoA, 42.5, true);
    expect(party.hostId).toBe(host.id);
    expect(party.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(party.playback).toMatchObject({
      kind: 'video',
      videoId: videoA,
      playing: true,
      position: 42.5,
      rate: 1,
    });
  });

  it('verlangt eine Anmeldung und ein normales, sichtbares Video', async () => {
    const anon = await app.inject({
      method: 'POST',
      url: '/api/v1/parties',
      payload: { videoId: videoA },
    });
    expect(anon.statusCode).toBe(401);
    const short = await app.inject({
      method: 'POST',
      url: '/api/v1/parties',
      headers: { cookie: host.cookie },
      payload: { videoId: shortId },
    });
    expect(short.statusCode).toBe(400);
    expect(short.json().error.code).toBe('PARTY_UNSUPPORTED');
    // Das private Video eines anderen gibt es für den Fremden nicht
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/parties',
      headers: { cookie: stranger.cookie },
      payload: { videoId: privateOfHost },
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('Einladung zeigt Gastgeber und Video — ein privates Video nur dem, der es sehen darf', async () => {
    const party = await startParty(videoA);
    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1/parties/code/${party.code}`,
      headers: { cookie: guest.cookie },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().party).toMatchObject({
      host: { id: host.id, name: 'Gastgeber' },
      video: { id: videoA, title: 'Film A' },
      joined: false,
    });

    const secret = await startParty(privateOfHost);
    const hidden = await app.inject({
      method: 'GET',
      url: `/api/v1/parties/code/${secret.code}`,
      headers: { cookie: guest.cookie },
    });
    expect(hidden.json().party.video).toBeNull();

    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/parties/code/gibtsnicht12',
      headers: { cookie: guest.cookie },
    });
    expect(bad.statusCode).toBe(404);
  });

  it('verbinden darf nur, wer beigetreten ist', async () => {
    const party = await startParty(videoA);
    const outsider = await connect(party.id, guest.cookie);
    const err = await outsider.next((m) => m.type === 'error');
    expect(err.code).toBe('PARTY_NOT_FOUND');
    expect((await outsider.closed()).code).toBe(4404);

    expect((await join(party.code, guest.cookie)).statusCode).toBe(200);
    const member = await connectMember(party.id, guest.cookie);
    const info = member.welcome.party as { members: { id: string }[]; playback: Playback };
    expect(info.members.map((m) => m.id)).toContain(guest.id);
    expect(info.playback.videoId).toBe(videoA);
    expect(typeof member.welcome.serverTime).toBe('number');
    member.ws.terminate();
  });
});

describe('Watch Party — Wiedergabe steuern', () => {
  it('Gastgeber steuert, alle bekommen den Stand; Gäste nur im Modus „alle"', async () => {
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);

    // Gastgeber startet bei 10 s
    h.send({ type: 'control', action: 'play', videoId: videoA, position: 10 });
    const seen = playbackOf(await g.next(isPlayback));
    expect(seen).toMatchObject({ videoId: videoA, playing: true, position: 10 });
    expect(seen.seq).toBeGreaterThan(party.playback.seq);
    await h.next(isPlayback); // der Absender bekommt seinen Stand ebenfalls

    // Gast darf im Modus 'host' nicht — bekommt den gültigen Stand zurück
    g.send({ type: 'control', action: 'pause', videoId: videoA, position: 11 });
    const denied = await g.next((m) => m.type === 'error');
    expect(denied.code).toBe('NOT_ALLOWED');
    expect(playbackOf(await g.next(isPlayback)).playing).toBe(true);

    // Umschalten nur durch den Gastgeber
    const byGuest = await app.inject({
      method: 'PATCH',
      url: `/api/v1/parties/${party.id}`,
      headers: { cookie: guest.cookie },
      payload: { controlMode: 'all' },
    });
    expect(byGuest.statusCode).toBe(403);
    const byHost = await app.inject({
      method: 'PATCH',
      url: `/api/v1/parties/${party.id}`,
      headers: { cookie: host.cookie },
      payload: { controlMode: 'all' },
    });
    expect(byHost.statusCode).toBe(200);
    await g.next((m) => m.type === 'members' && m.controlMode === 'all');

    g.send({ type: 'control', action: 'pause', videoId: videoA, position: 12.5 });
    const paused = playbackOf(await h.next(isPlayback));
    expect(paused).toMatchObject({ playing: false, position: 12.5 });

    // Geschwindigkeit
    h.send({ type: 'control', action: 'rate', videoId: videoA, position: 12.5, rate: 1.5 });
    expect(playbackOf(await g.next((m) => isPlayback(m) && playbackOf(m).rate === 1.5)).rate).toBe(
      1.5,
    );

    h.ws.terminate();
    g.ws.terminate();
  });

  it('ist der Gastgeber nicht da, dürfen alle steuern', async () => {
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const g = await connectMember(party.id, guest.cookie);
    g.send({ type: 'control', action: 'play', videoId: videoA, position: 3 });
    const pb = playbackOf(await g.next(isPlayback));
    expect(pb).toMatchObject({ playing: true, position: 3 });
    g.ws.terminate();
  });

  it('Videowechsel: beginnt vorn und spielt; Shorts werden abgelehnt', async () => {
    const party = await startParty(videoA, 100, false);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);

    h.send({ type: 'video', videoId: videoB });
    const pb = playbackOf(await g.next(isPlayback));
    expect(pb).toMatchObject({ videoId: videoB, playing: true, position: 0 });
    const by = (await h.next(isPlayback)).by as { id: string };
    expect(by.id).toBe(host.id);

    h.send({ type: 'video', videoId: shortId });
    const err = await h.next((m) => m.type === 'error');
    expect(err.code).toBe('PARTY_UNSUPPORTED');

    // Veralteter Befehl (noch für Video A): verworfen, Absender wird angeglichen
    h.drain();
    g.drain();
    h.send({ type: 'control', action: 'pause', videoId: videoA, position: 5 });
    const resync = playbackOf(await h.next(isPlayback));
    expect(resync).toMatchObject({ videoId: videoB, playing: true });
    await expect(g.next(isPlayback, 300)).rejects.toThrow();

    h.ws.terminate();
    g.ws.terminate();
  });

  it('Uhrabgleich: pong bringt die Client-Zeit zurück', async () => {
    const party = await startParty(videoA);
    const h = await connectMember(party.id, host.cookie);
    h.send({ type: 'ping', t: 1234.5 });
    const pong = await h.next((m) => m.type === 'pong');
    expect(pong.t).toBe(1234.5);
    expect(Math.abs((pong.serverTime as number) - Date.now())).toBeLessThan(2000);
    h.ws.terminate();
  });
});

describe('Watch Party — föderierte Videos (PeerTube)', () => {
  it('startet auf einem föderierten Video und zeigt es in der Einladung', async () => {
    const remoteId = await makeRemoteVideo('Vortrag von PeerTube');
    const party = await startParty(remoteId, 12, true, 'remote');
    expect(party.playback).toMatchObject({ kind: 'remote', videoId: remoteId, position: 12 });
    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1/parties/code/${party.code}`,
      headers: { cookie: guest.cookie },
    });
    expect(preview.json().party.video).toMatchObject({
      kind: 'remote',
      id: remoteId,
      title: 'Vortrag von PeerTube',
      channelName: 'PeerTube-Kanal',
      durationSeconds: 900,
    });
  });

  it('lehnt föderierte Shorts, Videos ohne Stream und Unbekanntes ab', async () => {
    const start = (videoId: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/parties',
        headers: { cookie: host.cookie },
        payload: { kind: 'remote', videoId },
      });
    const short = await start(await makeRemoteVideo('Kurz', { isShort: true }));
    expect(short.json().error.code).toBe('PARTY_UNSUPPORTED');
    const noStream = await start(await makeRemoteVideo('Ohne Stream', { hls: false }));
    expect(noStream.statusCode).toBe(409);
    // Eine lokale Video-ID ist kein föderiertes Video
    expect((await start(videoA)).statusCode).toBe(404);
  });

  it('wechselt zwischen lokal und föderiert — ohne Art bleibt es lokal', async () => {
    const remoteId = await makeRemoteVideo('Nächster Vortrag');
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);

    h.send({ type: 'video', kind: 'remote', videoId: remoteId });
    expect(playbackOf(await g.next(isPlayback))).toMatchObject({
      kind: 'remote',
      videoId: remoteId,
      playing: true,
      position: 0,
    });
    // Ältere Clients schicken keine Art → lokales Video
    h.send({ type: 'video', videoId: videoB });
    expect(playbackOf(await g.next(isPlayback))).toMatchObject({ kind: 'video', videoId: videoB });

    h.ws.terminate();
    g.ws.terminate();
  });
});

describe('Watch Party — Chat, Verlassen, Beenden', () => {
  it('Chat erreicht alle, Nachzügler bekommen den Verlauf', async () => {
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);
    g.send({ type: 'chat', text: '  Hallo zusammen!  ' });
    const chat = await h.next((m) => m.type === 'chat');
    expect(chat.message).toMatchObject({ text: 'Hallo zusammen!', user: { id: guest.id } });
    await g.next((m) => m.type === 'chat');

    g.ws.terminate();
    const again = await connectMember(party.id, guest.cookie);
    const history = again.welcome.messages as { text: string }[];
    expect(history.map((m) => m.text)).toEqual(['Hallo zusammen!']);
    h.ws.terminate();
    again.ws.terminate();
  });

  it('Gastgeber geht → Rolle an den Nächsten; der Letzte geht → Party endet', async () => {
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);
    g.drain();

    const leave = await app.inject({
      method: 'POST',
      url: `/api/v1/parties/${party.id}/leave`,
      headers: { cookie: host.cookie },
    });
    expect(leave.statusCode).toBe(200);
    expect((await h.closed()).code).toBe(4403);
    await g.next((m) => m.type === 'members' && m.hostId === guest.id);

    // Der alte Gastgeber ist kein Mitglied mehr
    const back = await connect(party.id, host.cookie);
    expect((await back.closed()).code).toBe(4404);

    await app.inject({
      method: 'POST',
      url: `/api/v1/parties/${party.id}/leave`,
      headers: { cookie: guest.cookie },
    });
    const ended = await app.inject({
      method: 'GET',
      url: `/api/v1/parties/code/${party.code}`,
      headers: { cookie: stranger.cookie },
    });
    expect(ended.statusCode).toBe(410);
  });

  it('Beenden durch den Gastgeber trennt alle; danach kein Beitritt mehr', async () => {
    const party = await startParty(videoA);
    await join(party.code, guest.cookie);
    const h = await connectMember(party.id, host.cookie);
    const g = await connectMember(party.id, guest.cookie);

    const byGuest = await app.inject({
      method: 'DELETE',
      url: `/api/v1/parties/${party.id}`,
      headers: { cookie: guest.cookie },
    });
    expect(byGuest.statusCode).toBe(403);

    const end = await app.inject({
      method: 'DELETE',
      url: `/api/v1/parties/${party.id}`,
      headers: { cookie: host.cookie },
    });
    expect(end.statusCode).toBe(200);
    expect((await g.next((m) => m.type === 'ended')).reason).toBe('host');
    expect((await g.closed()).code).toBe(4410);
    expect((await h.closed()).code).toBe(4410);

    expect((await join(party.code, stranger.cookie)).statusCode).toBe(410);
  });
});
