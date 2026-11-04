import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Gnadenfrist, Widerruf laufender Wiedergaben, Multistreaming und
// Zuschauerzählung — gegen eine nachgebaute MediaMTX-Control-API, die
// aufzeichnet, was der Server dort anfragt (Kicks, Pfad-Konfiguration).

interface FakeState {
  paths: Record<string, { name: string; source: unknown; online: boolean; readers: unknown[] }>;
  webrtc: unknown[];
  hls: unknown[];
  moq: unknown[];
  configs: Map<string, { name: string; forward: { dest: string; whipBearerToken?: string }[] }>;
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
        return json(res, 200, { items: [...state.configs.values()], pageCount: 1 });
      }
      if ((m = /^\/v3\/config\/paths\/(add|patch|delete)\/(.+)$/.exec(p))) {
        const [, op, rawName] = m;
        const name = decodeURIComponent(rawName!);
        state.configCalls.push(`${op}:${name}`);
        if (op === 'add') {
          if (state.configs.has(name)) return json(res, 400, { error: 'path already exists' });
          const body = (await readBody(req)) as { forward?: [] };
          state.configs.set(name, { name, forward: body.forward ?? [] });
          return json(res, 200, { status: 'ok' });
        }
        if (op === 'patch') {
          const current = state.configs.get(name);
          if (!current) return json(res, 404, { error: 'not found' });
          const body = (await readBody(req)) as { forward?: [] };
          if (body.forward) current.forward = body.forward;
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
