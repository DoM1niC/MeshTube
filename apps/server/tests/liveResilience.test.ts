import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Gnadenfrist, Widerruf laufender Wiedergaben, Multistreaming und
// Zuschauerzählung — gegen eine nachgebaute MediaMTX-Control-API, die
// aufzeichnet, was der Server dort anfragt (Kicks, Pfad-Konfiguration).

interface FakeState {
  paths: Record<
    string,
    { name: string; source: unknown; online: boolean; readers: unknown[]; tracks2?: unknown[] }
  >;
  webrtc: unknown[];
  hls: unknown[];
  moq: unknown[];
  configs: Map<
    string,
    { name: string; forward: { dest: string; whipBearerToken?: string }[]; [key: string]: unknown }
  >;
  forwardDests: Record<string, unknown[]>;
  kicks: string[];
  configCalls: string[];
}

const state: FakeState = {
  paths: {},
  webrtc: [],
  hls: [],
  moq: [],
  configs: new Map(),
  forwardDests: {},
  kicks: [],
  configCalls: [],
};

function resetFake() {
  state.paths = {};
  state.webrtc = [];
  state.hls = [];
  state.moq = [];
  state.configs = new Map();
  state.forwardDests = {};
  state.kicks = [];
  state.configCalls = [];
}

/**
 * Wie MediaMTX seit Ende Nov. 2026: Zugangsdaten in Konfigurations-Antworten
 * geschwärzt (SRT `streamid`/`passphrase`, WHIP-Bearer).
 */
function redactedConf(conf: { forward: { dest: string; whipBearerToken?: string }[] }) {
  return {
    ...conf,
    forward: conf.forward.map((f) => ({
      ...f,
      dest: f.dest.replace(/([?&](?:passphrase|streamid)=)[^&#]+/g, '$1<redacted>'),
      ...(f.whipBearerToken ? { whipBearerToken: '<redacted>' } : {}),
    })),
  };
}

let fake: Server;
let app: FastifyInstance;
let live: typeof import('../src/services/liveStreams.js');
let liveAccess: typeof import('../src/services/liveAccess.js');
let revocation: typeof import('../src/services/liveRevocation.js');
let restream: typeof import('../src/services/liveRestream.js');
let viewersSvc: typeof import('../src/services/liveViewers.js');
let settingsSvc: typeof import('../src/services/settings.js');
let channelsSvc: typeof import('../src/services/channels.js');
let usersSvc: typeof import('../src/services/users.js');

let owner: { id: string; cookie: string };
let memberA: { id: string; cookie: string };
let memberB: { id: string; cookie: string };
let channelId: string;
let handle: string;

const SECRET = 'test-mediamtx-secret';

function json(res: import('node:http').ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: import('node:http').IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

beforeAll(async () => {
  fake = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const p = url.pathname;
      let m: RegExpExecArray | null;
      if (req.method === 'GET' && (m = /^\/v3\/paths\/get\/(.+)$/.exec(p))) {
        const path = state.paths[decodeURIComponent(m[1]!)];
        return path ? json(res, 200, path) : json(res, 404, { error: 'not found' });
      }
      // Wie MediaMTX seit Ende Nov. 2026: Leser als eigene Liste
      if (req.method === 'GET' && p === '/v3/paths/readers/list') {
        const path = state.paths[url.searchParams.get('path') ?? ''];
        return path
          ? json(res, 200, { items: path.readers, pageCount: 1 })
          : json(res, 404, { error: 'path not found' });
      }
      if (req.method === 'GET' && p === '/v3/paths/list') {
        return json(res, 200, { items: Object.values(state.paths), pageCount: 1 });
      }
      if (p === '/v3/webrtc/sessions/list') return json(res, 200, { items: state.webrtc });
      if (p === '/v3/hls/sessions/list') return json(res, 200, { items: state.hls });
      if (p === '/v3/moq/sessions/list') return json(res, 200, { items: state.moq });
      if (p === '/v3/rtmp/conns/list' || p === '/v3/rtmps/conns/list') {
        return json(res, 200, { items: [] });
      }
      if (req.method === 'POST' && (m = /^\/v3\/(.+)\/kick\/(.+)$/.exec(p))) {
        state.kicks.push(`${m[1]}:${m[2]}`);
        return json(res, 200, { status: 'ok' });
      }
      if (p === '/v3/config/paths/list') {
        return json(res, 200, {
          items: [...state.configs.values()].map(redactedConf),
          pageCount: 1,
        });
      }
      if ((m = /^\/v3\/config\/paths\/(get|add|patch|delete)\/(.+)$/.exec(p))) {
        const [, op, rawName] = m;
        // Wie MediaMTX: Pfadnamen dürfen „/" enthalten (`_restream/<handle>`)
        const name = rawName!.split('/').map(decodeURIComponent).join('/');
        if (op === 'get') {
          const conf = state.configs.get(name);
          return conf ? json(res, 200, redactedConf(conf)) : json(res, 404, { error: 'not found' });
        }
        state.configCalls.push(`${op}:${name}`);
        if (op === 'add') {
          if (state.configs.has(name)) return json(res, 400, { error: 'path already exists' });
          const body = (await readBody(req)) as Record<string, unknown>;
          state.configs.set(name, { ...body, name, forward: (body.forward as []) ?? [] });
          return json(res, 200, { status: 'ok' });
        }
        if (op === 'patch') {
          const current = state.configs.get(name);
          if (!current) return json(res, 404, { error: 'not found' });
          const body = (await readBody(req)) as Record<string, unknown>;
          Object.assign(current, body);
          return json(res, 200, { status: 'ok' });
        }
        if (!state.configs.delete(name)) return json(res, 404, { error: 'not found' });
        return json(res, 200, { status: 'ok' });
      }
      if (p === '/v3/paths/forward-dests/list') {
        const items = state.forwardDests[url.searchParams.get('path') ?? ''];
        return items ? json(res, 200, { items }) : json(res, 404, { error: 'path not found' });
      }
      return json(res, 404, { error: 'unknown endpoint' });
    })();
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const port = (fake.address() as AddressInfo).port;

  app = await createTestApp();
  live = await import('../src/services/liveStreams.js');
  liveAccess = await import('../src/services/liveAccess.js');
  revocation = await import('../src/services/liveRevocation.js');
  restream = await import('../src/services/liveRestream.js');
  viewersSvc = await import('../src/services/liveViewers.js');
  settingsSvc = await import('../src/services/settings.js');
  channelsSvc = await import('../src/services/channels.js');
  usersSvc = await import('../src/services/users.js');

  owner = await register('owner@test.de', 'Owner');
  memberA = await register('a@test.de', 'Mitglied A');
  memberB = await register('b@test.de', 'Mitglied B');
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: owner.cookie },
  });
  channelId = mine.json()[0].id;
  handle = mine.json()[0].handle;

  await settingsSvc.updateSettings({
    livestreamingEnabled: true,
    livestreamPermission: 'all',
    mediamtxApiUrl: `http://127.0.0.1:${port}`,
    mediamtxAuthSecret: SECRET,
  });
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => fake.close(() => resolve()));
});

beforeEach(() => {
  resetFake();
});

async function channel() {
  return (await channelsSvc.findChannelById(channelId))!;
}

/** Stream frisch live schalten (vorher sauber beenden). */
async function goLive() {
  await live.endStream(await channel());
  await live.setStreamLive(await channel(), true);
}

describe('Gnadenfrist bei kurzen Abbrüchen', () => {
  it('Publisher kommt binnen Frist zurück: derselbe Stream läuft weiter', async () => {
    await goLive();
    const before = (await live.findStreamByChannelId(channelId))!;
    await live.setStreamLive(await channel(), false);
    const waiting = (await live.findStreamByChannelId(channelId))!;
    expect(waiting.status).toBe('live');
    expect(waiting.offlineSince).not.toBeNull();
    // Zuschauer erfahren davon
    const settings = await settingsSvc.getSettings();
    expect(live.toPublicLiveStream(waiting, await channel(), 0, settings).reconnecting).toBe(true);

    await live.setStreamLive(await channel(), true, undefined, 'webrtc');
    const resumed = (await live.findStreamByChannelId(channelId))!;
    expect(resumed.status).toBe('live');
    expect(resumed.offlineSince).toBeNull();
    expect(resumed.startedAt).toBe(before.startedAt);
    expect(resumed.ingestProtocol).toBe('webrtc');
  });

  it('nach Ablauf beendet der Reconciler-Weg nur, wenn MediaMTX den Pfad nicht mehr kennt', async () => {
    await goLive();
    await live.setStreamLive(await channel(), false);
    const waiting = (await live.findStreamByChannelId(channelId))!;
    const later = waiting.offlineSince! + live.LIVE_RECONNECT_GRACE_MS;

    // Hook verpasst, Publisher ist aber da → bleibt live, Frist aufgehoben
    state.paths[handle] = {
      name: handle,
      source: { type: 'rtmpConn', id: 'pub-1' },
      online: true,
      readers: [],
    };
    await live.finishStreamIfGone(channelId, undefined, later);
    expect((await live.findStreamByChannelId(channelId))!.offlineSince).toBeNull();

    // Wirklich weg → Ende, endedAt = Zeitpunkt des Abbruchs
    delete state.paths[handle];
    await live.setStreamLive(await channel(), false);
    const again = (await live.findStreamByChannelId(channelId))!;
    await live.finishStreamIfGone(
      channelId,
      undefined,
      again.offlineSince! + live.LIVE_RECONNECT_GRACE_MS,
    );
    const ended = (await live.findStreamByChannelId(channelId))!;
    expect(ended.status).toBe('offline');
    expect(ended.endedAt).toBe(again.offlineSince);
  });

  it('„Stream beenden" trennt den Publisher und endet sofort', async () => {
    await goLive();
    state.paths[handle] = {
      name: handle,
      source: { type: 'webRTCSession', id: 'pub-2' },
      online: true,
      readers: [],
    };
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/end`,
      headers: { cookie: owner.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('offline');
    expect(state.kicks).toContain('webrtc/sessions:pub-2');
  });

  it('nur Kanalverwalter dürfen beenden', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/end`,
      headers: { cookie: memberA.cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('Ende des Publishers (runOnUnavailable mit Grund)', () => {
  /** Publish wie MediaMTX: Auth-Hook mit Session-ID, danach live. */
  async function publishWithKey(sessionId: string) {
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    const key = await live.rotateStreamKey(ownerUser, channelId);
    await live.endStream(await channel());
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
      payload: { action: 'publish', path: handle, protocol: 'rtmp', password: key, id: sessionId },
    });
    expect(res.statusCode).toBe(200);
    expect((await live.findStreamByChannelId(channelId))!.status).toBe('live');
  }

  async function unavailable(query: string) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/notready/${SECRET}?path=${handle}${query}`,
    });
    expect(res.statusCode).toBe(200);
    return (await live.findStreamByChannelId(channelId))!;
  }

  it('OBS beendet sauber (Stream-Key, unpublished): sofort vorbei, keine Gnadenfrist', async () => {
    await publishWithKey('obs-1');
    const stream = await unavailable('&reason=unpublished&source=obs-1');
    expect(stream.status).toBe('offline');
    expect(stream.offlineSince).toBeNull();
  });

  it('Verbindung abgerissen oder älteres MediaMTX ohne Grund: Gnadenfrist', async () => {
    await publishWithKey('obs-2');
    const lost = await unavailable('&reason=disconnected&source=obs-2');
    expect(lost.status).toBe('live');
    expect(lost.offlineSince).not.toBeNull();

    await publishWithKey('obs-3');
    const old = await unavailable('');
    expect(old.status).toBe('live');
    expect(old.offlineSince).not.toBeNull();
  });

  it('eigene Clients (Ticket) melden sich auch beim Neuverbinden ab: Gnadenfrist', async () => {
    await goLive();
    const publishers = await import('../src/services/livePublishers.js');
    await publishers.rememberPublisher('app-1', 'ticket');
    const stream = await unavailable('&reason=unpublished&source=app-1');
    expect(stream.status).toBe('live');
    expect(stream.offlineSince).not.toBeNull();
  });

  it('neuer Publisher hat übernommen: kein Abbruch', async () => {
    await publishWithKey('obs-4');
    const replaced = await unavailable('&reason=replaced&source=obs-4');
    expect(replaced.status).toBe('live');
    expect(replaced.offlineSince).toBeNull();

    // OBS gestoppt und sofort neu gestartet, der Hook der alten Sitzung kommt
    // erst danach an: Der neue Stream läuft weiter.
    await publishWithKey('obs-5');
    state.paths[handle] = {
      name: handle,
      source: { type: 'rtmpConn', id: 'obs-6' },
      online: true,
      readers: [],
    };
    const restarted = await unavailable('&reason=unpublished&source=obs-5');
    expect(restarted.status).toBe('live');
    await live.endStream(await channel());
  });
});

describe('Widerruf laufender Wiedergaben', () => {
  async function openSession(sessionId: string, viewerId: string) {
    const stream = (await live.findStreamByChannelId(channelId))!;
    const user = (await usersSvc.findUserById(viewerId))!;
    const ticket = liveAccess.issueLiveTicket(stream, await channel(), {
      id: user.id,
      role: user.role,
    });
    // Genau so ruft MediaMTX den Hook beim Aufbau einer Session auf
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
      payload: { action: 'read', path: handle, protocol: 'webrtc', token: ticket, id: sessionId },
    });
    return res.statusCode;
  }

  it('trennt nur, wer nicht mehr darf — und unbekannte Sessions', async () => {
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    await live.updateLiveStream(ownerUser, channelId, { access: 'circle' });
    const stream = (await live.findStreamByChannelId(channelId))!;
    await liveAccess.addLiveAudienceMember(stream.id, memberA.id);
    await liveAccess.addLiveAudienceMember(stream.id, memberB.id);
    await goLive();

    expect(await openSession('sess-a', memberA.id)).toBe(200);
    expect(await openSession('sess-b', memberB.id)).toBe(200);
    // Nicht-Mitglied kommt gar nicht erst rein
    expect(await openSession('sess-o', owner.id)).toBe(200); // Inhaber darf immer

    state.paths[handle] = {
      name: handle,
      source: { type: 'rtmpConn', id: 'pub' },
      online: true,
      readers: [
        { type: 'webRTCSession', id: 'sess-a' },
        { type: 'hlsSession', id: 'sess-b' },
        { type: 'webRTCSession', id: 'sess-o' },
        { type: 'moqSession', id: 'sess-unbekannt' },
        { type: 'rtspConn', id: 'nicht-kickbar' },
      ],
    };

    await liveAccess.removeLiveAudienceMember(stream.id, memberA.id);
    // removeLiveAudienceMember stößt den Widerruf asynchron an
    for (let i = 0; i < 50 && state.kicks.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(state.kicks.sort()).toEqual(['moq/sessions:sess-unbekannt', 'webrtc/sessions:sess-a']);
  });

  it('Passwortwechsel entwertet alle Passwort-Sessions', async () => {
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    await live.updateLiveStream(ownerUser, channelId, { access: 'password', password: 'alt-1234' });
    await goLive();
    const stream = (await live.findStreamByChannelId(channelId))!;
    const guestTicket = liveAccess.unlockLiveStream(stream, await channel(), 'alt-1234')!;
    const hook = await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
      payload: {
        action: 'read',
        path: handle,
        protocol: 'hls',
        token: guestTicket,
        id: 'sess-gast',
      },
    });
    expect(hook.statusCode).toBe(200);
    state.paths[handle] = {
      name: handle,
      source: { type: 'rtmpConn', id: 'pub' },
      online: true,
      readers: [{ type: 'hlsSession', id: 'sess-gast' }],
    };
    // Gleiches Passwort, Stream unverändert → niemand fliegt
    expect(await revocation.revokeLiveReaders(channelId)).toBe(0);

    await live.updateLiveStream(ownerUser, channelId, { password: 'neu-5678' });
    for (let i = 0; i < 50 && state.kicks.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(state.kicks).toEqual(['hls/sessions:sess-gast']);
  });

  it('offener Stream: kein Widerruf', async () => {
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    await live.updateLiveStream(ownerUser, channelId, { access: 'inherit' });
    await goLive();
    state.paths[handle] = {
      name: handle,
      source: { type: 'rtmpConn', id: 'pub' },
      online: true,
      readers: [{ type: 'webRTCSession', id: 'irgendwer' }],
    };
    expect(await revocation.revokeLiveReaders(channelId)).toBe(0);
    expect(state.kicks).toEqual([]);
  });
});

describe('Multistreaming', () => {
  // Ohne Ton-Brücke geht alles direkt (wie vor der Brücke)
  beforeAll(async () => {
    await settingsSvc.updateSettings({ liveRestreamAudioBridge: false });
  });

  it('legt die MediaMTX-Konfiguration an, meldet Zustände und räumt wieder ab', async () => {
    await live.endStream(await channel());
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'YouTube', url: 'rtmp://127.0.0.1:1935/live2/', streamKey: 'ab-cd/ef' },
    });
    expect(created.statusCode).toBe(201);
    const list = created.json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      name: 'YouTube',
      url: 'rtmp://127.0.0.1:1935/live2',
      hasKey: true,
      enabled: true,
      state: 'offline',
    });
    // Klartext-Key kommt nie zurück
    expect(created.body).not.toContain('ab-cd');
    expect(state.configs.get(handle)?.forward).toEqual([
      { dest: 'rtmp://127.0.0.1:1935/live2#ab-cd%2Fef' },
    ]);

    // SRT-Ziel: Schlüssel als streamid, Reihenfolge = Anlegereihenfolge
    const srt = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'Eigener', url: 'srt://127.0.0.1:9000?latency=200', streamKey: 'geheim' },
    });
    expect(srt.statusCode).toBe(201);
    expect(state.configs.get(handle)?.forward[1]?.dest).toBe(
      'srt://127.0.0.1:9000?latency=200&streamid=geheim',
    );

    // Live: Zustand je Ziel über `pos`
    await live.setStreamLive(await channel(), true);
    state.forwardDests[handle] = [
      { id: 'f1', pos: 1, state: 'forwarding', lastError: '', outboundBytes: 4242 },
      { id: 'f2', pos: 2, state: 'error', lastError: 'connection refused', outboundBytes: 0 },
    ];
    const status = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
    });
    const [yt, own] = status.json().items;
    expect(yt).toMatchObject({ state: 'forwarding', outboundBytes: 4242, lastError: null });
    expect(own).toMatchObject({ state: 'error', lastError: 'connection refused' });

    // Abschalten → nur noch ein Ziel weiterleiten
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/live/studio/${channelId}/destinations/${yt.id}`,
      headers: { cookie: owner.cookie },
      payload: { enabled: false },
    });
    expect(state.configs.get(handle)?.forward).toHaveLength(1);

    // MediaMTX neu gestartet: Konfiguration weg → Reconciler stellt sie her
    state.configs.clear();
    await restream.reconcileRestreams();
    expect(state.configs.get(handle)?.forward).toHaveLength(1);
    // Danach schreibt er nichts mehr, obwohl MediaMTX die streamid schwärzt
    // (sonst alle 15 s ein PATCH je Kanal)
    const calls = state.configCalls.length;
    await restream.reconcileRestreams();
    expect(state.configCalls.slice(calls)).toEqual([]);

    // Alle Ziele gelöscht → eigene Konfiguration verschwindet
    for (const item of [yt, own]) {
      await app.inject({
        method: 'DELETE',
        url: `/api/v1/live/studio/${channelId}/destinations/${item.id}`,
        headers: { cookie: owner.cookie },
      });
    }
    expect(state.configs.has(handle)).toBe(false);
    expect((await live.findStreamByChannelId(channelId))!.restreamConfigured).toBe(false);
    await live.endStream(await channel());
  });

  it('lehnt Zugangsdaten in der URL, fremde Schemata und fremde Nutzer ab', async () => {
    const withCreds = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'X', url: 'rtmp://user:pass@127.0.0.1/app' },
    });
    expect(withCreds.statusCode).toBe(400);
    expect(withCreds.json().error.code).toBe('INVALID_DESTINATION');

    const withHash = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'X', url: 'rtmp://127.0.0.1/app#key' },
    });
    expect(withHash.statusCode).toBe(400);

    const http = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'X', url: 'http://127.0.0.1/app' },
    });
    expect(http.statusCode).toBe(400);

    const foreign = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: memberA.cookie },
    });
    expect(foreign.statusCode).toBe(403);
  });

  it('Admin-Schalter aus: kein neues Ziel, bestehende werden nicht mehr weitergeleitet', async () => {
    const add = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'Twitch', url: 'rtmp://127.0.0.1/app', streamKey: 'k' },
    });
    expect(add.statusCode).toBe(201);
    expect(state.configs.get(handle)?.forward).toHaveLength(1);

    await settingsSvc.updateSettings({ liveRestreamEnabled: false });
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name: 'Noch eins', url: 'rtmp://127.0.0.1/app' },
    });
    expect(blocked.statusCode).toBe(403);
    await restream.reconcileRestreams();
    expect(state.configs.has(handle)).toBe(false);
    await settingsSvc.updateSettings({ liveRestreamEnabled: true });
  });
});

describe('Ton-Brücke (Opus → AAC nur wo nötig)', () => {
  let bridge: typeof import('../src/lib/restreamBridge.js');
  const ids: string[] = [];

  beforeAll(async () => {
    bridge = await import('../src/lib/restreamBridge.js');
    await settingsSvc.updateSettings({ liveRestreamAudioBridge: true });
    // Ziele früherer Blöcke weg — hier zählt die genaue Liste
    const old = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
    });
    for (const item of old.json().items as { id: string }[]) {
      await app.inject({
        method: 'DELETE',
        url: `/api/v1/live/studio/${channelId}/destinations/${item.id}`,
        headers: { cookie: owner.cookie },
      });
    }
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    await live.updateLiveStream(ownerUser, channelId, { access: 'inherit' });
  });

  afterAll(async () => {
    for (const id of ids) {
      await app.inject({
        method: 'DELETE',
        url: `/api/v1/live/studio/${channelId}/destinations/${id}`,
        headers: { cookie: owner.cookie },
      });
    }
    await live.endStream(await channel());
  });

  async function addDest(name: string, url: string, streamKey: string) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
      payload: { name, url, streamKey },
    });
    expect(res.statusCode).toBe(201);
    const list = res.json() as { items: { id: string; name: string }[] };
    const id = list.items.find((i) => i.name === name)!.id;
    ids.push(id);
    return id;
  }

  function source(codecs: string[]) {
    state.paths[handle] = {
      name: handle,
      source: { type: 'webRTCSession', id: 'pub' },
      online: true,
      readers: [],
      tracks2: codecs.map((codec) => ({ codec })),
    };
  }

  it('erkennt Opus ohne AAC als umzuwandeln, AAC nie', () => {
    expect(bridge.audioNeedsConversion(['H264', 'Opus'])).toBe(true);
    expect(bridge.audioNeedsConversion(['H264', 'MPEG-4 Audio'])).toBe(false);
    expect(bridge.audioNeedsConversion(['H264'])).toBe(false);
    expect(bridge.audioNeedsConversion(null)).toBeNull();
  });

  it('Opus-Quelle: RTMP-Ziele über die Brücke (Video kopiert), WHIP direkt', async () => {
    await live.endStream(await channel());
    await addDest('Twitch', 'rtmp://127.0.0.1/app', 'tw-key');
    await addDest('Eigener WHIP', 'whips://127.0.0.1/whip', 'whip-key');

    // Offline / Spuren unbekannt: RTMP zurückgehalten, keine Brücke
    expect(state.configs.get(handle)?.forward).toEqual([
      { dest: 'whips://127.0.0.1/whip', whipBearerToken: 'whip-key' },
    ]);
    expect(state.configs.has(bridge.bridgePath(handle))).toBe(false);

    await live.setStreamLive(await channel(), true, undefined, 'webrtc');
    source(['H264', 'Opus']);
    // So meldet MediaMTX den Start (runOnAvailable) — der Hook gleicht sofort ab
    await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/ready/${SECRET}?path=${handle}`,
    });
    for (let i = 0; i < 50 && !state.configs.has(bridge.bridgePath(handle)); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const conf = state.configs.get(bridge.bridgePath(handle))!;
    expect(conf).toBeDefined();
    expect(conf.forward).toEqual([{ dest: 'rtmp://127.0.0.1/app#tw-key' }]);
    expect(conf.record).toBe(false);
    expect(conf.runOnInitRestart).toBe(true);
    const command = String(conf.runOnInit);
    expect(command).toContain('-c:v copy');
    expect(command).toContain('-c:a aac');
    expect(command).toContain(
      `-i rtsp://mt-restream:${bridge.restreamPassword(handle)}@127.0.0.1:$RTSP_PORT/${handle} `,
    );
    expect(command.endsWith(`@127.0.0.1:$RTSP_PORT/_restream/${handle}`)).toBe(true);
    expect(state.configs.get(handle)?.forward).toHaveLength(1);

    // Status je Pfad zugeordnet, Umwandlung sichtbar
    state.forwardDests[handle] = [{ id: 'm1', pos: 1, state: 'forwarding', outboundBytes: 10 }];
    state.forwardDests[bridge.bridgePath(handle)] = [
      { id: 'b1', pos: 1, state: 'forwarding', outboundBytes: 99 },
    ];
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}/destinations`,
      headers: { cookie: owner.cookie },
    });
    const body = list.json();
    expect(body.audioConversion).toBe(true);
    const twitch = body.items.find((i: { name: string }) => i.name === 'Twitch');
    const whip = body.items.find((i: { name: string }) => i.name === 'Eigener WHIP');
    expect(twitch).toMatchObject({ audioConversion: true, state: 'forwarding', outboundBytes: 99 });
    expect(whip).toMatchObject({ audioConversion: false, state: 'forwarding', outboundBytes: 10 });
  });

  it('AAC-Quelle: keine Brücke, alles direkt', async () => {
    source(['H264', 'MPEG-4 Audio']);
    state.configs.set(bridge.bridgePath(handle), {
      name: bridge.bridgePath(handle),
      forward: [{ dest: 'rtmp://127.0.0.1/app#tw-key' }],
    });
    await restream.reconcileRestreams();
    expect(state.configs.has(bridge.bridgePath(handle))).toBe(false);
    expect(state.configs.get(handle)?.forward).toEqual([
      { dest: 'rtmp://127.0.0.1/app#tw-key' },
      { dest: 'whips://127.0.0.1/whip', whipBearerToken: 'whip-key' },
    ]);
  });

  it('Brücken-Zugang am Auth-Hook: nur Lesen des Kanals und Schreiben des internen Pfads', async () => {
    const pass = bridge.restreamPassword(handle);
    const hook = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
        payload: { protocol: 'rtsp', ...payload },
      });
    const internal = bridge.bridgePath(handle);
    expect(
      (await hook({ action: 'read', path: handle, user: 'mt-restream', password: pass }))
        .statusCode,
    ).toBe(200);
    expect(
      (await hook({ action: 'publish', path: internal, user: 'mt-restream', password: pass }))
        .statusCode,
    ).toBe(200);
    expect(
      (await hook({ action: 'read', path: handle, user: 'mt-restream', password: 'falsch' }))
        .statusCode,
    ).toBe(401);
    // RTSP fragt zuerst ohne Zugang — für den internen Pfad muss das 401 sein
    expect((await hook({ action: 'publish', path: internal })).statusCode).toBe(401);
    expect((await hook({ action: 'read', path: internal })).statusCode).toBe(401);
    // Zugang eines anderen Kanals passt nicht
    expect(
      (
        await hook({
          action: 'read',
          path: handle,
          user: 'mt-restream',
          password: bridge.restreamPassword('anderer'),
        })
      ).statusCode,
    ).toBe(401);
    // Kein Lesen fremder Pfade über „publish"-Richtung
    expect(
      (await hook({ action: 'publish', path: handle, user: 'mt-restream', password: pass }))
        .statusCode,
    ).toBe(401);
  });

  it('Widerruf trennt die Brücke nicht', async () => {
    const ownerUser = (await usersSvc.findUserById(owner.id))!;
    await live.updateLiveStream(ownerUser, channelId, { access: 'registered' });
    await app.inject({
      method: 'POST',
      url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
      payload: {
        action: 'read',
        path: handle,
        protocol: 'rtsp',
        user: 'mt-restream',
        password: bridge.restreamPassword(handle),
        id: 'sess-bruecke',
      },
    });
    source(['H264', 'Opus']);
    state.paths[handle]!.readers = [
      { type: 'rtspSession', id: 'sess-bruecke' },
      { type: 'webRTCSession', id: 'sess-fremd' },
    ];
    state.kicks = [];
    await revocation.revokeLiveReaders(channelId);
    // Als Menge: Der vom Zugriffswechsel angestoßene Widerruf kann parallel
    // laufen und dieselbe Session ein zweites Mal trennen.
    expect([...new Set(state.kicks)]).toEqual(['webrtc/sessions:sess-fremd']);
    await live.updateLiveStream(ownerUser, channelId, { access: 'inherit' });
  });

  it('Streamende baut die Brücke ab', async () => {
    source(['H264', 'Opus']);
    await restream.syncRestream(channelId);
    expect(state.configs.has(bridge.bridgePath(handle))).toBe(true);
    delete state.paths[handle];
    await live.endStream(await channel());
    for (let i = 0; i < 50 && state.configs.has(bridge.bridgePath(handle)); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(state.configs.has(bridge.bridgePath(handle))).toBe(false);
    // RTMP wieder zurückgehalten bis zum nächsten Start
    expect(state.configs.get(handle)?.forward).toEqual([
      { dest: 'whips://127.0.0.1/whip', whipBearerToken: 'whip-key' },
    ]);
  });
});

describe('Zuschauerzählung', () => {
  it('zählt WHEP- und MoQ-Sessions je Session, HLS je IP, ohne eigene Werkzeuge', async () => {
    state.webrtc = [
      { id: 'w1', path: 'zaehl', state: 'read' },
      { id: 'w2', path: 'zaehl', state: 'read' },
      { id: 'w3', path: 'zaehl', state: 'publish' },
    ];
    state.hls = [
      { id: 'h1', path: 'zaehl', remoteAddr: '1.2.3.4:5000' },
      { id: 'h2', path: 'zaehl', remoteAddr: '1.2.3.4:5001' },
      { id: 'h3', path: 'zaehl', remoteAddr: '5.6.7.8:1', userAgent: 'Lavf/61.1.100' },
    ];
    state.moq = [
      { id: 'm1', path: 'zaehl', state: 'read' },
      { id: 'm2', path: 'zaehl', state: 'idle' },
    ];
    expect(await viewersSvc.countViewers('zaehl')).toBe(4);
  });
});
