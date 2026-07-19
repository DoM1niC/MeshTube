import { createServer, type Server } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let baseUrl: string;
let cookie: string;
let channelHandle: string;
let channelId: string;

// ── Mock-Remote-Instanz (simuliert PeerTube/MeshTube-Gegenstelle) ─────
let mock: Server;
let mockUrl: string;
let mockKeys: { publicKeyPem: string; privateKeyPem: string };
const mockInbox: Array<Record<string, unknown>> = [];
// Videos, die die Mock-Instanz in ihrer Outbox listet (Backfill-Tests setzen das)
type MockVideo = { id: string; title: string; hls: string };
let mockOutboxVideos: MockVideo[] = []; // Outbox-Seite 1
let mockOutboxPage2Videos: MockVideo[] = []; // Outbox-Seite 2 (leer = keine 2. Seite)
// Zusätzliche rohe Announce-Items auf Seite 1 (z. B. Cross-Host-URIs für SSRF-Test)
let mockOutboxExtraItems: Array<Record<string, unknown>> = [];

function mockActorUri(): string {
  return `${mockUrl}/actor`;
}

function mockVideoDoc(v: { id: string; title: string; hls: string }): Record<string, unknown> {
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${mockUrl}/videos/${v.id}`,
    type: 'Video',
    name: v.title,
    content: 'Backfill-Beschreibung',
    duration: 'PT120S',
    published: new Date().toISOString(),
    icon: [{ type: 'Image', url: `${mockUrl}/thumbs/${v.id}.jpg`, mediaType: 'image/jpeg' }],
    url: [
      { type: 'Link', mediaType: 'text/html', href: `${mockUrl}/watch/${v.id}` },
      { type: 'Link', mediaType: 'application/x-mpegURL', href: v.hls },
    ],
  };
}

async function startMockRemote(): Promise<void> {
  const { generateRsaKeyPair } = await import('../src/lib/httpSignature.js');
  mockKeys = generateRsaKeyPair();
  const AP = { 'content-type': 'application/activity+json' };
  mock = createServer((req, res) => {
    const url = new URL(req.url ?? '/', mockUrl);
    const path = url.pathname;
    if (req.method === 'GET' && path === '/actor') {
      res.writeHead(200, AP);
      res.end(
        JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: mockActorUri(),
          type: 'Group',
          preferredUsername: 'remotekanal',
          name: 'Remote Kanal',
          inbox: `${mockUrl}/inbox`,
          outbox: `${mockUrl}/outbox`,
          publicKey: {
            id: `${mockActorUri()}#main-key`,
            owner: mockActorUri(),
            publicKeyPem: mockKeys.publicKeyPem,
          },
        }),
      );
      return;
    }
    // Outbox: OrderedCollection, ggf. mehrseitig (Seite 1 → next → Seite 2)
    const announce = (v: MockVideo) => ({
      type: 'Announce',
      actor: mockActorUri(),
      object: `${mockUrl}/videos/${v.id}`,
    });
    if (req.method === 'GET' && path === '/outbox') {
      const page = url.searchParams.get('page');
      if (page === '1') {
        res.writeHead(200, AP);
        res.end(
          JSON.stringify({
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${mockUrl}/outbox?page=1`,
            type: 'OrderedCollectionPage',
            orderedItems: [...mockOutboxVideos.map(announce), ...mockOutboxExtraItems],
            ...(mockOutboxPage2Videos.length ? { next: `${mockUrl}/outbox?page=2` } : {}),
          }),
        );
      } else if (page === '2') {
        res.writeHead(200, AP);
        res.end(
          JSON.stringify({
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${mockUrl}/outbox?page=2`,
            type: 'OrderedCollectionPage',
            orderedItems: mockOutboxPage2Videos.map(announce),
          }),
        );
      } else {
        res.writeHead(200, AP);
        res.end(
          JSON.stringify({
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${mockUrl}/outbox`,
            type: 'OrderedCollection',
            totalItems: mockOutboxVideos.length + mockOutboxPage2Videos.length,
            first: `${mockUrl}/outbox?page=1`,
          }),
        );
      }
      return;
    }
    // Einzelnes Video-Objekt (vom Backfill nachgeladen) — über beide Seiten
    if (req.method === 'GET' && path.startsWith('/videos/')) {
      const id = path.slice('/videos/'.length);
      const v = [...mockOutboxVideos, ...mockOutboxPage2Videos].find((x) => x.id === id);
      if (!v) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, AP);
      res.end(JSON.stringify(mockVideoDoc(v)));
      return;
    }
    if (req.method === 'POST' && path === '/inbox') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        mockInbox.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(202).end();
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const address = mock.address();
  mockUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

// Signierte AP-Anfrage der Mock-Instanz an unseren Server
async function mockSend(path: string, activity: Record<string, unknown>, tamper = false) {
  const { signRequest } = await import('../src/lib/httpSignature.js');
  const body = JSON.stringify(activity);
  const url = `${baseUrl}${path}`;
  const headers = signRequest({
    keyId: `${mockActorUri()}#main-key`,
    privateKeyPem: mockKeys.privateKeyPem,
    method: 'POST',
    url,
    body,
  });
  if (tamper) {
    headers.signature = (headers.signature ?? '').replace(/signature="....?/, 'signature="XXXX');
  }
  return fetch(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/activity+json' },
    body,
  });
}

beforeAll(async () => {
  app = await createTestApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  await startMockRemote();

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'fed@test.de', password: 'passwort123', displayName: 'Fediversum' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  channelHandle = mine.json()[0].handle;
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => mock.close(resolve));
});

async function makeReadyPublicVideo(title: string): Promise<string> {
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
      visibility: 'public',
      publishedAt: Date.now(),
      durationSeconds: 30,
      hlsPath: `videos/${id}/hls/master.m3u8`,
    })
    .where(eq(videos.id, id));
  return id;
}

describe('Discovery', () => {
  it('WebFinger löst lokale Kanäle auf', async () => {
    const domain = new URL('http://localhost:5173').host;
    const res = await app.inject({
      method: 'GET',
      url: `/.well-known/webfinger?resource=acct:${channelHandle}@${domain}`,
    });
    expect(res.statusCode).toBe(200);
    const jrd = res.json();
    expect(jrd.links[0].href).toContain(`/ap/channels/${channelHandle}`);
  });

  it('Kanal-Actor ist ein Group-Objekt mit Public Key', async () => {
    const res = await app.inject({ method: 'GET', url: `/ap/channels/${channelHandle}` });
    expect(res.statusCode).toBe(200);
    const actor = res.json();
    expect(actor.type).toBe('Group');
    expect(actor.publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    expect(actor.inbox).toContain('/inbox');
  });

  it('NodeInfo meldet software=meshtube', async () => {
    const res = await app.inject({ method: 'GET', url: '/nodeinfo/2.0' });
    expect(res.json().software.name).toBe('meshtube');
  });
});

describe('Eingehende Follows', () => {
  it('verarbeitet signierte Follows und sendet Accept', async () => {
    const res = await mockSend(`/ap/channels/${channelHandle}/inbox`, {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/follows/1`,
      type: 'Follow',
      actor: mockActorUri(),
      object: `http://localhost:5173/ap/channels/${channelHandle}`,
    });
    expect(res.status).toBe(202);

    // Accept kam bei der Mock-Instanz an
    const accept = mockInbox.find((a) => a.type === 'Accept');
    expect(accept).toBeDefined();

    // Follower-Collection zählt 1
    const followers = await app.inject({
      method: 'GET',
      url: `/ap/channels/${channelHandle}/followers`,
    });
    expect(followers.json().totalItems).toBe(1);
  });

  it('lehnt manipulierte Signaturen ab (401)', async () => {
    const res = await mockSend(
      `/ap/channels/${channelHandle}/inbox`,
      {
        type: 'Follow',
        actor: mockActorUri(),
        object: `http://localhost:5173/ap/channels/${channelHandle}`,
      },
      true,
    );
    expect(res.status).toBe(401);
  });

  it('lehnt unsignierte Anfragen ab (401)', async () => {
    const res = await fetch(`${baseUrl}/ap/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/activity+json' },
      body: JSON.stringify({ type: 'Follow', actor: mockActorUri(), object: 'x' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('Ausgehende Video-Föderation', () => {
  it('liefert neue öffentliche Videos an Follower aus', async () => {
    mockInbox.length = 0;
    const videoId = await makeReadyPublicVideo('Foederiertes Video');
    const { federateVideo } = await import('../src/services/federation.js');
    const { findVideoById } = await import('../src/services/videos.js');
    const { findChannelById } = await import('../src/services/channels.js');
    const video = (await findVideoById(videoId))!;
    const channel = (await findChannelById(channelId))!;
    await federateVideo(video, channel, 'Create');

    const create = mockInbox.find((a) => a.type === 'Create');
    expect(create).toBeDefined();
    const object = create!.object as Record<string, unknown>;
    expect(object.type).toBe('Video');
    expect(object.name).toBe('Foederiertes Video');
    expect(JSON.stringify(object.url)).toContain('x-mpegURL');
  });

  it('AP-Video-Objekt ist öffentlich abrufbar', async () => {
    const videoId = await makeReadyPublicVideo('AP Objekt Video');
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().type).toBe('Video');
    expect(res.json().duration).toBe('PT30S');
  });
});

describe('Remote-Kanälen folgen', () => {
  it('Follow an Remote-Instanz senden, Videos empfangen, Abo-Feed zeigt sie', async () => {
    mockInbox.length = 0;
    // Nutzer folgt der Mock-Instanz (direkte Actor-URI)
    const follow = await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/remote',
      headers: { cookie },
      payload: { handle: mockActorUri() },
    });
    expect(follow.statusCode).toBe(200);
    expect(follow.json().remote.handle).toContain('remotekanal@');

    // Unsere Instanz hat einen Follow gesendet
    const sentFollow = mockInbox.find((a) => a.type === 'Follow');
    expect(sentFollow).toBeDefined();

    // Remote-Instanz schickt ein neues Video (Create, signiert)
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/creates/1`,
      type: 'Create',
      actor: mockActorUri(),
      object: {
        id: `${mockUrl}/videos/1`,
        type: 'Video',
        name: 'Remote Video Premiere',
        content: 'Von der anderen Instanz',
        duration: 'PT90S',
        published: new Date().toISOString(),
        url: [
          { type: 'Link', mediaType: 'text/html', href: `${mockUrl}/watch/1` },
          {
            type: 'Link',
            mediaType: 'application/x-mpegURL',
            href: `${mockUrl}/hls/1/master.m3u8`,
          },
        ],
      },
    });
    expect(res.status).toBe(202);

    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/subscriptions/feed',
      headers: { cookie },
    });
    const remoteItem = feed.json().items.find((i: { remote: boolean }) => i.remote === true);
    expect(remoteItem).toBeDefined();
    expect(remoteItem.video.title).toBe('Remote Video Premiere');
    expect(remoteItem.video.hlsUrl).toContain('master.m3u8');
    // Story-Erkennung: PT90S ≤ 180 s ⇒ Short
    expect(remoteItem.video.isShort).toBe(true);
  });

  it('Remote-Videos über 3 Minuten sind KEINE Shorts', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/creates/lang`,
      type: 'Create',
      actor: mockActorUri(),
      object: {
        id: `${mockUrl}/videos/lang`,
        type: 'Video',
        name: 'Remote Langvideo',
        duration: 'PT10M',
        published: new Date().toISOString(),
        url: [{ type: 'Link', mediaType: 'text/html', href: `${mockUrl}/watch/lang` }],
      },
    });
    expect(res.status).toBe(202);
    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/subscriptions/feed',
      headers: { cookie },
    });
    const item = feed
      .json()
      .items.find(
        (i: { remote: boolean; video: { title: string } }) =>
          i.remote && i.video.title === 'Remote Langvideo',
      );
    expect(item).toBeDefined();
    expect(item.video.isShort).toBe(false);
  });

  it('lokale Kanäle abonnieren + Abo-Feed', async () => {
    // zweiter Nutzer abonniert den Kanal des ersten
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'abonnent@test.de', password: 'passwort123', displayName: 'Abonnent' },
    });
    const subCookie = extractSessionCookie(reg.headers['set-cookie']);

    const sub = await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: subCookie },
    });
    expect(sub.statusCode).toBe(200);

    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/subscriptions/feed',
      headers: { cookie: subCookie },
    });
    expect(feed.json().items.length).toBeGreaterThan(0);
    expect(feed.json().items.some((i: { remote: boolean }) => i.remote === false)).toBe(true);

    const status = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/status/${channelId}`,
      headers: { cookie: subCookie },
    });
    expect(status.json().subscribed).toBe(true);
  });
});

describe('Outbox-Backfill (Pull)', () => {
  // Aktuellen Remote-Actor (aus dem vorherigen Follow) laden
  async function remoteActor() {
    const { db } = await import('../src/db/index.js');
    const { remoteActors } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const actor = await db
      .select()
      .from(remoteActors)
      .where(eq(remoteActors.uri, mockActorUri()))
      .get();
    expect(actor).toBeDefined();
    return actor!;
  }
  async function remoteFeedTitles(): Promise<string[]> {
    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/subscriptions/feed',
      headers: { cookie },
    });
    return feed
      .json()
      .items.filter((i: { remote: boolean }) => i.remote)
      .map((i: { video: { title: string } }) => i.video.title);
  }

  // Vor jedem Test einen sauberen Outbox-Zustand herstellen
  beforeEach(() => {
    mockOutboxVideos = [];
    mockOutboxPage2Videos = [];
    mockOutboxExtraItems = [];
  });
  afterAll(() => {
    mockOutboxVideos = [];
    mockOutboxPage2Videos = [];
    mockOutboxExtraItems = [];
  });

  it('lädt bestehende Videos aus der Outbox eines gefolgten Kanals', async () => {
    mockOutboxVideos = [
      { id: 'ob1', title: 'Outbox Video A', hls: `${mockUrl}/hls/ob1/master.m3u8` },
      { id: 'ob2', title: 'Outbox Video B', hls: `${mockUrl}/hls/ob2/master.m3u8` },
    ];
    const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
    const saved = await backfillRemoteActorVideos(await remoteActor(), { maxVideos: 10 });
    expect(saved).toBe(2);

    const titles = await remoteFeedTitles();
    expect(titles).toContain('Outbox Video A');
    expect(titles).toContain('Outbox Video B');
  });

  it('zählt nur NEUE Videos (erneuter Backfill ohne Neues → 0)', async () => {
    mockOutboxVideos = [
      { id: 'ob1', title: 'Outbox Video A', hls: `${mockUrl}/hls/ob1/master.m3u8` },
    ];
    const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
    // ob1 wurde im vorherigen Test bereits gespeichert → kein Neuzugang
    const saved = await backfillRemoteActorVideos(await remoteActor(), { maxVideos: 10 });
    expect(saved).toBe(0);
  });

  it('POST /subscriptions/refresh backfillt die Remote-Abos des Nutzers', async () => {
    mockOutboxVideos = [
      { id: 'ob3', title: 'Outbox Video C', hls: `${mockUrl}/hls/ob3/master.m3u8` },
    ];
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/refresh',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().refreshed).toBeGreaterThanOrEqual(1);
    expect(await remoteFeedTitles()).toContain('Outbox Video C');
  });

  it('überspringt Cross-Host-URIs aus der Outbox (SSRF-Schutz)', async () => {
    // Zweite, „fremde" Instanz auf anderem Port, die ein valides Video liefert
    const foreign = createServer((req, res) => {
      const base = `http://${req.headers.host}`;
      res.writeHead(200, { 'content-type': 'application/activity+json' });
      res.end(
        JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${base}${req.url}`,
          type: 'Video',
          name: 'Fremdes Video',
          duration: 'PT30S',
          published: new Date().toISOString(),
          url: [{ type: 'Link', mediaType: 'application/x-mpegURL', href: `${base}/hls.m3u8` }],
        }),
      );
    });
    await new Promise<void>((resolve) => foreign.listen(0, '127.0.0.1', resolve));
    const addr = foreign.address();
    const foreignUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      mockOutboxVideos = [{ id: 'same1', title: 'Gleiche Instanz', hls: `${mockUrl}/hls/s.m3u8` }];
      // Announce, dessen object-URI auf die FREMDE Instanz zeigt → muss verworfen werden
      mockOutboxExtraItems = [
        { type: 'Announce', actor: mockActorUri(), object: `${foreignUrl}/foreign-video` },
      ];
      const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
      const saved = await backfillRemoteActorVideos(await remoteActor(), { maxVideos: 10 });
      // Nur das Same-Host-Video wird importiert, das Cross-Host-Video NICHT (auch
      // wenn es fetchbar+valide wäre) — der Guard greift VOR dem Fetch.
      expect(saved).toBe(1);
      const titles = await remoteFeedTitles();
      expect(titles).toContain('Gleiche Instanz');
      expect(titles).not.toContain('Fremdes Video');
    } finally {
      await new Promise((resolve) => foreign.close(resolve));
    }
  });

  it('folgt der Outbox-Pagination über mehrere Seiten', async () => {
    mockOutboxVideos = [{ id: 'pg1', title: 'Seite1 Video', hls: `${mockUrl}/hls/pg1.m3u8` }];
    mockOutboxPage2Videos = [{ id: 'pg2', title: 'Seite2 Video', hls: `${mockUrl}/hls/pg2.m3u8` }];
    const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
    const saved = await backfillRemoteActorVideos(await remoteActor(), { maxVideos: 10, maxPages: 5 });
    expect(saved).toBe(2);
    const titles = await remoteFeedTitles();
    expect(titles).toContain('Seite1 Video');
    // Seite-2-Video ist NUR über den `next`-Verweis erreichbar
    expect(titles).toContain('Seite2 Video');
  });

  it('respektiert maxPages und stoppt am Seitenlimit', async () => {
    mockOutboxVideos = [{ id: 'mp1', title: 'MP Seite1', hls: `${mockUrl}/hls/mp1.m3u8` }];
    mockOutboxPage2Videos = [{ id: 'mp2', title: 'MP Seite2', hls: `${mockUrl}/hls/mp2.m3u8` }];
    const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
    // maxPages:1 → nur Seite 1, Seite 2 (via next) wird NICHT geholt
    const saved = await backfillRemoteActorVideos(await remoteActor(), { maxVideos: 10, maxPages: 1 });
    expect(saved).toBe(1);
    const titles = await remoteFeedTitles();
    expect(titles).toContain('MP Seite1');
    expect(titles).not.toContain('MP Seite2');
  });

  it('gibt -1 zurück, wenn für den Nutzer bereits ein Refresh läuft', async () => {
    const { refreshUserRemoteVideos } = await import('../src/services/federation.js');
    const { db } = await import('../src/db/index.js');
    const { follows } = await import('../src/db/schema.js');
    const someUser = (await db.select().from(follows).get())!.userId;
    // Zwei parallele Aufrufe: der zweite muss am In-Flight-Guard scheitern
    const [a, b] = await Promise.all([
      refreshUserRemoteVideos(someUser),
      refreshUserRemoteVideos(someUser),
    ]);
    expect([a, b]).toContain(-1);
  });
});

describe('Blockierte Instanzen', () => {
  it('Inbox lehnt blockierte Domains ab (403)', async () => {
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { federationBlockedDomains: [new URL(mockUrl).host] },
    });
    expect(patch.statusCode).toBe(200);

    const res = await mockSend('/ap/inbox', {
      type: 'Follow',
      actor: mockActorUri(),
      object: `http://localhost:5173/ap/channels/${channelHandle}`,
    });
    expect(res.status).toBe(403);

    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { federationBlockedDomains: [] },
    });
  });

  it('Föderation global deaktivierbar', async () => {
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { federationEnabled: false },
    });
    const actor = await app.inject({ method: 'GET', url: `/ap/channels/${channelHandle}` });
    expect(actor.statusCode).toBe(403);
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { federationEnabled: true },
    });
  });
});

describe('Wiedergabeverlauf', () => {
  it('speichert Aufrufe im Verlauf und kann ihn löschen', async () => {
    const videoId = await makeReadyPublicVideo('Verlauf Video');
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/view`,
      headers: { cookie },
    });
    const history = await app.inject({
      method: 'GET',
      url: '/api/v1/history',
      headers: { cookie },
    });
    expect(
      history.json().items.some((i: { video: { id: string } }) => i.video.id === videoId),
    ).toBe(true);

    const clear = await app.inject({
      method: 'DELETE',
      url: '/api/v1/history',
      headers: { cookie },
    });
    expect(clear.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/v1/history', headers: { cookie } });
    expect(after.json().items).toHaveLength(0);
  });
});
