import { createServer, type Server } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
// veränderbar, um eingehende Actor-Updates (force-refresh) zu testen
let mockActorSummary = 'Beschreibung des Remote-Kanals';
// Engagement-Zähler pro Mock-Video (PeerTube-Stil: views inline, Rest Collections)
const mockVideoStats = new Map<
  string,
  { views: number; likes: number; dislikes: number; comments: number }
>();
// Kommentar-Notes pro Mock-Video (werden über die comments-Collection geliefert)
type MockNote = { id: string; content: string; inReplyTo?: string; published: string };
const mockVideoComments = new Map<string, MockNote[]>();
// Kapitel pro Mock-Video (PeerTube: hasParts-Collection mit hasPart-Array)
const mockVideoChapters = new Map<string, Array<{ name: string; startOffset: number }>>();
// als sensibel (NSFW) markierte Mock-Videos
const mockVideoSensitive = new Set<string>();
// Video-Art laut Origin (mt:isShort) — überstimmt die Dauer-Heuristik
const mockVideoIsShort = new Map<string, boolean>();
// Zähler direkt im Video-Objekt (MeshTube-Erweiterung, spart Collection-Fetches)
const mockVideoInlineCounts = new Map<
  string,
  { likesCount?: number; dislikesCount?: number; commentsCount?: number }
>();

function mockActorUri(): string {
  return `${mockUrl}/actor`;
}

function mockVideoDoc(v: { id: string; title: string; hls: string }): Record<string, unknown> {
  const stats = mockVideoStats.get(v.id);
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
    // Zähler nur mitliefern, wenn Stats hinterlegt sind — Docs ohne Stats
    // testen den „fehlende Felder nullen nichts"-Pfad
    ...(stats
      ? {
          views: stats.views,
          likes: `${mockUrl}/videos/${v.id}/likes`,
          dislikes: `${mockUrl}/videos/${v.id}/dislikes`,
          comments: `${mockUrl}/videos/${v.id}/comments`,
        }
      : {}),
    ...(mockVideoChapters.has(v.id) ? { hasParts: `${mockUrl}/videos/${v.id}/chapters` } : {}),
    ...(mockVideoSensitive.has(v.id) ? { sensitive: true } : {}),
    ...(mockVideoIsShort.has(v.id) ? { isShort: mockVideoIsShort.get(v.id) } : {}),
    ...(mockVideoInlineCounts.get(v.id) ?? {}),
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
          summary: mockActorSummary,
          icon: { type: 'Image', mediaType: 'image/webp', url: `${mockUrl}/avatar.webp` },
          // Banner als Array (PeerTube liefert `image` mal als Array, mal als Objekt)
          image: [{ type: 'Image', mediaType: 'image/webp', url: `${mockUrl}/banner.webp` }],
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
    // Kapitel-Collection eines Videos (PeerTube-Format)
    const chapMatch = path.match(/^\/videos\/([^/]+)\/chapters$/);
    if (req.method === 'GET' && chapMatch) {
      res.writeHead(200, AP);
      res.end(
        JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${mockUrl}${path}`,
          hasPart: mockVideoChapters.get(chapMatch[1]!) ?? [],
        }),
      );
      return;
    }
    // Engagement-Collections eines Videos (VOR der /videos/:id-Route matchen)
    const colMatch = path.match(/^\/videos\/([^/]+)\/(likes|dislikes|comments)$/);
    if (req.method === 'GET' && colMatch) {
      const [, vid, kind] = colMatch as unknown as [
        string,
        string,
        'likes' | 'dislikes' | 'comments',
      ];
      const stats = mockVideoStats.get(vid);
      if (!stats) {
        res.writeHead(404).end();
        return;
      }
      if (kind === 'comments' && url.searchParams.get('page') === '1') {
        res.writeHead(200, AP);
        res.end(
          JSON.stringify({
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${mockUrl}${path}?page=1`,
            type: 'OrderedCollectionPage',
            orderedItems: (mockVideoComments.get(vid) ?? []).map((n) => ({
              id: n.id,
              type: 'Note',
              content: n.content,
              attributedTo: mockActorUri(),
              ...(n.inReplyTo ? { inReplyTo: n.inReplyTo } : {}),
              published: n.published,
            })),
          }),
        );
        return;
      }
      res.writeHead(200, AP);
      res.end(
        JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${mockUrl}${path}`,
          type: 'OrderedCollection',
          totalItems: stats[kind],
          ...(kind === 'comments' ? { first: `${mockUrl}${path}?page=1` } : {}),
        }),
      );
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

// Wie makeReadyPublicVideo, aber mit Original-Maßen + Größe → buildVideoObject
// erzeugt daraus den PeerTube-tauglichen video/mp4-„web-video"-Eintrag.
async function makeReadyVideoWithOriginal(
  title: string,
  dims: { width: number; height: number; sizeBytes: number },
): Promise<string> {
  const id = await makeReadyPublicVideo(title);
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      originalPath: `videos/${id}/original.mp4`,
      width: dims.width,
      height: dims.height,
      originalSizeBytes: dims.sizeBytes,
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

  it('Kanal-Actor föderiert Banner (image) und Beschreibung (summary)', async () => {
    const { db } = await import('../src/db/index.js');
    const { channels } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(channels)
      .set({ bannerPath: `channels/${channelId}/banner-x.webp`, description: 'Mein Kanal' })
      .where(eq(channels.id, channelId));

    const res = await app.inject({ method: 'GET', url: `/ap/channels/${channelHandle}` });
    const actor = res.json();
    expect(actor.image?.type).toBe('Image');
    expect(actor.image?.url).toContain(`channels/${channelId}/banner-x.webp`);
    expect(actor.summary).toBe('Mein Kanal');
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

  it('pusht Kanal-Änderungen als Update an Follower-Instanzen', async () => {
    // Der Mock folgt unserem Kanal aus dem vorherigen Test.
    mockInbox.length = 0;
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie },
      payload: { description: 'Frische Kanalbeschreibung' },
    });
    expect(patch.statusCode).toBe(200);

    const update = mockInbox.find((a) => a.type === 'Update');
    expect(update).toBeDefined();
    const actorObj = update!.object as Record<string, unknown>;
    expect(actorObj.type).toBe('Group');
    expect(actorObj.summary).toBe('Frische Kanalbeschreibung');
  });

  it('„Jetzt föderieren" schickt auch Video-Updates (sonst bleiben Metadaten drüben alt)', async () => {
    await makeReadyPublicVideo('Refederate Video');
    mockInbox.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/federate`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);

    // Die Video-Updates laufen nebenher — eine fremde Instanz darf die
    // Antwort nicht aufhalten.
    await vi.waitFor(() => {
      const videoUpdate = mockInbox.find(
        (a) => a.type === 'Update' && (a.object as Record<string, unknown>)?.type === 'Video',
      );
      expect(videoUpdate).toBeDefined();
      // Genau darum geht es: das Feld, das PeerTube sonst nie neu liest
      expect((videoUpdate!.object as Record<string, unknown>).commentsPolicy).toBe(1);
    });
  });
  it('Studio-Button POST /channels/:id/federate pusht den Actor an Follower', async () => {
    mockInbox.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/federate`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().delivered).toBe(1);
    expect(mockInbox.some((a) => a.type === 'Update')).toBe(true);
  });

  // Mastodon-Nutzer landen häufig beim Person-Actor: er steht als Autor unter
  // jedem föderierten Kommentar. Ein Follow dorthin muss denselben Kanal
  // abonnieren — sonst wartet die Gegenstelle ewig auf ein Accept.
  it('nimmt auch Follows auf den Person-Actor an (Accept von genau diesem Actor)', async () => {
    mockInbox.length = 0;
    const res = await mockSend('/ap/accounts/' + channelHandle + '/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/follows/person`,
      type: 'Follow',
      actor: mockActorUri(),
      object: `http://localhost:5173/ap/accounts/${channelHandle}`,
    });
    expect(res.status).toBe(202);

    const accept = mockInbox.find((a) => a.type === 'Accept');
    expect(accept).toBeDefined();
    // Mastodon verwirft ein Accept, dessen Actor nicht das Follow-Ziel ist
    expect(accept!.actor).toBe(`http://localhost:5173/ap/accounts/${channelHandle}`);

    const followers = await app.inject({
      method: 'GET',
      url: `/ap/channels/${channelHandle}/followers`,
    });
    expect(followers.json().totalItems).toBe(1);
  });

  it('Undo eines Person-Follows entfernt den Follower wieder', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/follows/person/undo`,
      type: 'Undo',
      actor: mockActorUri(),
      object: {
        type: 'Follow',
        actor: mockActorUri(),
        object: `http://localhost:5173/ap/accounts/${channelHandle}`,
      },
    });
    expect(res.status).toBe(202);
    const followers = await app.inject({
      method: 'GET',
      url: `/ap/channels/${channelHandle}/followers`,
    });
    expect(followers.json().totalItems).toBe(0);

    // Für die folgenden Tests wieder dem Kanal folgen
    await mockSend(`/ap/channels/${channelHandle}/inbox`, {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/follows/1`,
      type: 'Follow',
      actor: mockActorUri(),
      object: `http://localhost:5173/ap/channels/${channelHandle}`,
    });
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
  it('liefert neue öffentliche Videos als Announce an Follower aus', async () => {
    mockInbox.length = 0;
    const videoId = await makeReadyPublicVideo('Foederiertes Video');
    const { federateVideo } = await import('../src/services/federation.js');
    const { findVideoById } = await import('../src/services/videos.js');
    const { findChannelById } = await import('../src/services/channels.js');
    const video = (await findVideoById(videoId))!;
    const channel = (await findChannelById(channelId))!;
    await federateVideo(video, channel, 'Create');

    // Erstveröffentlichung → Announce mit Video-URI (PeerTube-kompatibel; der
    // Remote-Server dereferenziert das Video signiert per GET /ap/videos/:id).
    const announce = mockInbox.find((a) => a.type === 'Announce');
    expect(announce).toBeDefined();
    expect(announce!.object).toBe(`http://localhost:5173/ap/videos/${videoId}`);
  });

  it('schickt zur Erstveröffentlichung Create (Konto) UND Announce (Kanal)', async () => {
    mockInbox.length = 0;
    const videoId = await makeReadyPublicVideo('Create und Announce');
    const { federateVideo } = await import('../src/services/federation.js');
    const { findVideoById } = await import('../src/services/videos.js');
    const { findChannelById } = await import('../src/services/channels.js');
    await federateVideo(
      (await findVideoById(videoId))!,
      (await findChannelById(channelId))!,
      'Create',
    );

    // Mastodon braucht den Create: ein Announce allein erzeugt dort nur einen
    // Boost eines Status, den es sonst selbst holen müsste.
    const create = mockInbox.find((a) => a.type === 'Create');
    expect(create).toBeDefined();
    expect(String(create!.actor)).toContain('/ap/accounts/');
    const object = create!.object as Record<string, unknown>;
    expect(object.type).toBe('Video');
    expect(object.id).toBe(`http://localhost:5173/ap/videos/${videoId}`);
    // Mastodon zieht den Link für die Vorschaukarte aus dem text/html-Eintrag
    const html = (object.url as Array<Record<string, unknown>>).find(
      (u) => u.mediaType === 'text/html',
    );
    expect(html?.href).toBe(`http://localhost:5173/watch/${videoId}`);
    expect(object.to).toContain('https://www.w3.org/ns/activitystreams#Public');
    expect(mockInbox.some((a) => a.type === 'Announce')).toBe(true);
  });

  it('`updated` trägt die letzte Änderung, nicht das Veröffentlichungsdatum', async () => {
    const videoId = await makeReadyPublicVideo('Updated-Feld');
    type Timestamps = { updated: string; published: string };
    const first = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    const before = first.json() as Timestamps;
    // Frisch veröffentlicht: updated == published
    expect(before.updated).toBe(before.published);

    // Metadaten ändern → updated muss vorrücken, sonst verwirft die
    // Gegenstelle jedes Update als „nicht neuer" und die Kopie bleibt für
    // immer auf dem Stand des Erstimports.
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie },
      payload: { title: 'Updated-Feld (bearbeitet)' },
    });
    const second = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    const after = second.json() as Timestamps;
    expect(Date.parse(after.updated)).toBeGreaterThan(Date.parse(before.updated));
    expect(after.published).toBe(before.published);
  });
  it('AP-Video-Objekt ist öffentlich abrufbar und PeerTube-kompatibel', async () => {
    const videoId = await makeReadyPublicVideo('AP Objekt Video');
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    expect(res.statusCode).toBe(200);
    const obj = res.json() as Record<string, unknown>;
    expect(obj.type).toBe('Video');
    expect(obj.duration).toBe('PT30S');
    // PeerTube-Pflichtfeld `updated`, sonst wird das Video verworfen.
    expect(typeof obj.updated).toBe('string');
    // uuid MUSS als UUID v4 daherkommen (PeerTube isUUIDValid pinnt auf v4) —
    // Versions-Nibble (Index 14) muss '4' sein, nicht '7' (unsere echte v7-ID).
    expect(obj.uuid as string).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/i);
    // HLS-url-Eintrag braucht ein Array `tag`, sonst filtert PeerTube ihn weg.
    const hls = (obj.url as Array<Record<string, unknown>>).find(
      (u) => u.mediaType === 'application/x-mpegURL',
    );
    expect(hls).toBeDefined();
    expect(Array.isArray(hls!.tag)).toBe(true);
  });

  it('AP-Video-Objekt enthält ein video/mp4 „web-video" (PeerTube importiert nur mit echter Datei)', async () => {
    const videoId = await makeReadyVideoWithOriginal('AP WebVideo', {
      width: 608,
      height: 1080,
      sizeBytes: 4537070,
    });
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    expect(res.statusCode).toBe(200);
    const obj = res.json() as Record<string, unknown>;
    const mp4 = (obj.url as Array<Record<string, unknown>>).find(
      (u) => u.mediaType === 'video/mp4',
    );
    expect(mp4).toBeDefined();
    // PeerTubes isRemoteVideoUrlValid verlangt gültige height + size (Ints).
    expect(mp4!.height).toBe(1080);
    expect(mp4!.width).toBe(608);
    expect(mp4!.size).toBe(4537070);
    expect(typeof mp4!.href).toBe('string');
    expect(mp4!.href).toMatch(/original\.mp4$/);
  });

  it('AP-Video ohne gespeicherte Maße hat KEINEN video/mp4-Eintrag (Guard)', async () => {
    // makeReadyPublicVideo setzt weder originalPath noch width/height.
    const videoId = await makeReadyPublicVideo('Ohne Maße');
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    const obj = res.json() as Record<string, unknown>;
    const mp4 = (obj.url as Array<Record<string, unknown>>).find(
      (u) => u.mediaType === 'video/mp4',
    );
    expect(mp4).toBeUndefined();
  });

  it('Kanal-Outbox ist paginiert (OrderedCollection→Page mit Announce-Items)', async () => {
    await makeReadyPublicVideo('Outbox Video');
    const root = await app.inject({ method: 'GET', url: `/ap/channels/${channelHandle}/outbox` });
    expect(root.statusCode).toBe(200);
    const rootJson = root.json() as Record<string, unknown>;
    expect(rootJson.type).toBe('OrderedCollection');
    expect(typeof rootJson.first).toBe('string');
    expect(rootJson.orderedItems).toBeUndefined();

    const page = await app.inject({
      method: 'GET',
      url: `/ap/channels/${channelHandle}/outbox?page=1`,
    });
    const pageJson = page.json() as Record<string, unknown>;
    expect(pageJson.type).toBe('OrderedCollectionPage');
    const items = pageJson.orderedItems as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.type).toBe('Announce');
    expect(typeof items[0]!.object).toBe('string');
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

  it('übernimmt Avatar, Banner UND Beschreibung (AP icon/image/summary) des Remote-Kanals', async () => {
    // Abo besteht bereits aus dem vorherigen Test → idempotent, liefert remote.id.
    const follow = await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/remote',
      headers: { cookie },
      payload: { handle: mockActorUri() },
    });
    expect(follow.statusCode).toBe(200);
    const remoteId = follow.json().remote.id as string;

    const ch = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-channels/${remoteId}`,
      headers: { cookie },
    });
    expect(ch.statusCode).toBe(200);
    expect(ch.json().avatarUrl).toBe(`${mockUrl}/avatar.webp`);
    expect(ch.json().bannerUrl).toBe(`${mockUrl}/banner.webp`);
    expect(ch.json().description).toBe('Beschreibung des Remote-Kanals');
  });

  it('übernimmt eingehende Actor-Updates sofort (force-refresh der Beschreibung)', async () => {
    const follow = await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/remote',
      headers: { cookie },
      payload: { handle: mockActorUri() },
    });
    const remoteId = follow.json().remote.id as string;

    // Remote ändert seine Beschreibung und pusht ein Actor-Update (Selbst-Update).
    mockActorSummary = 'Ganz neue Beschreibung';
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/updates/1`,
      type: 'Update',
      actor: mockActorUri(),
      object: { id: mockActorUri(), type: 'Group' },
    });
    expect(res.status).toBe(202);

    const ch = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-channels/${remoteId}`,
      headers: { cookie },
    });
    expect(ch.json().description).toBe('Ganz neue Beschreibung');
    mockActorSummary = 'Beschreibung des Remote-Kanals'; // für Folgetests zurücksetzen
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
    const saved = await backfillRemoteActorVideos(await remoteActor(), {
      maxVideos: 10,
      maxPages: 5,
    });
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
    const saved = await backfillRemoteActorVideos(await remoteActor(), {
      maxVideos: 10,
      maxPages: 1,
    });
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

describe('Interaktionen mit Remote-Videos', () => {
  // lokale remote_videos-Zeile zu einer Mock-Video-ID laden
  async function dbRemoteVideo(mockId: string) {
    const { db } = await import('../src/db/index.js');
    const { remoteVideos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    return db
      .select()
      .from(remoteVideos)
      .where(eq(remoteVideos.uri, `${mockUrl}/videos/${mockId}`))
      .get();
  }

  async function backfill() {
    const { db } = await import('../src/db/index.js');
    const { remoteActors } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const actor = (await db
      .select()
      .from(remoteActors)
      .where(eq(remoteActors.uri, mockActorUri()))
      .get())!;
    const { backfillRemoteActorVideos } = await import('../src/services/federation.js');
    await backfillRemoteActorVideos(actor, { maxVideos: 10 });
  }

  let statsRemoteId: string;

  beforeAll(async () => {
    mockOutboxVideos = [{ id: 'stats1', title: 'Stats Video', hls: `${mockUrl}/hls/stats1.m3u8` }];
    mockVideoStats.set('stats1', { views: 42, likes: 5, dislikes: 2, comments: 0 });
    await backfill();
    statsRemoteId = (await dbRemoteVideo('stats1'))!.id;
  });

  afterAll(() => {
    mockOutboxVideos = [];
    mockVideoStats.clear();
    mockVideoComments.clear();
    mockVideoChapters.clear();
    mockVideoSensitive.clear();
    mockVideoIsShort.clear();
    mockVideoInlineCounts.clear();
  });

  it('übernimmt die Video-Art der Origin (mt:isShort schlägt die Dauer-Regel)', async () => {
    // 30 s, aber die Origin sagt ausdrücklich „kein Short" → wir dürfen daraus
    // keinen Short machen (genau das passierte vorher über die Dauer-Regel).
    mockOutboxVideos = [
      { id: 'art1', title: 'Kurz aber Video', hls: `${mockUrl}/hls/art1.m3u8` },
      { id: 'art2', title: 'Lang aber Short', hls: `${mockUrl}/hls/art2.m3u8` },
    ];
    mockVideoIsShort.set('art1', false);
    mockVideoIsShort.set('art2', true);
    await backfill();
    // mockVideoDoc liefert immer PT120S — art1 wäre nach Dauer ein Short
    expect((await dbRemoteVideo('art1'))!.isShort).toBe(false);
    expect((await dbRemoteVideo('art2'))!.isShort).toBe(true);
    mockVideoIsShort.clear();
  });

  it('liest Engagement-Zahlen direkt aus dem Video-Objekt (ohne Collection-Fetch)', async () => {
    mockOutboxVideos = [{ id: 'inl1', title: 'Inline Zähler', hls: `${mockUrl}/hls/inl1.m3u8` }];
    // KEINE mockVideoStats → es gibt gar keine Collections zum Abrufen
    mockVideoInlineCounts.set('inl1', { likesCount: 7, dislikesCount: 1, commentsCount: 3 });
    await backfill();
    const row = (await dbRemoteVideo('inl1'))!;
    expect(row.likesCount).toBe(7);
    expect(row.dislikesCount).toBe(1);
    expect(row.commentsCount).toBe(3);
    mockVideoInlineCounts.clear();
  });

  it('Mention-Vorschläge listen föderierte Kanäle ohne Domain-Dopplung', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/mentions/suggest?q=remotekanal',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const remote = (res.json().items as Array<{ kind: string; handle: string; name: string }>).find(
      (i) => i.kind === 'remote',
    );
    expect(remote).toBeDefined();
    // remote_actors.handle ist bereits name@domain — es darf nicht
    // ...@domain@domain herauskommen
    expect(remote!.handle.match(/@/g)?.length).toBe(1);
    expect(remote!.handle).toContain('remotekanal@');
  });

  it('übernimmt Views/Likes/Dislikes/Kommentar-Zähler der Origin beim Backfill', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const video = res.json();
    expect(video.views).toBe(42);
    expect(video.likesCount).toBe(5);
    expect(video.dislikesCount).toBe(2);
    expect(video.commentsCount).toBe(0);
  });

  it('Update-Activity OHNE Zähler-Felder nullt lokale Zähler nicht', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/updates/stats1`,
      type: 'Update',
      actor: mockActorUri(),
      object: {
        id: `${mockUrl}/videos/stats1`,
        type: 'Video',
        name: 'Stats Video (bearbeitet)',
        duration: 'PT120S',
        published: new Date().toISOString(),
        url: [{ type: 'Link', mediaType: 'text/html', href: `${mockUrl}/watch/stats1` }],
      },
    });
    expect(res.status).toBe(202);
    const row = (await dbRemoteVideo('stats1'))!;
    expect(row.title).toBe('Stats Video (bearbeitet)');
    expect(row.views).toBe(42);
    expect(row.likesCount).toBe(5);
    expect(row.dislikesCount).toBe(2);
  });

  it('View-Ping zählt lokal, sendet View-Activity an die Origin und dedupliziert', async () => {
    mockInbox.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}/view`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const view = mockInbox.find((a) => a.type === 'View');
    expect(view).toBeDefined();
    expect(view!.object).toBe(`${mockUrl}/videos/stats1`);
    expect((await dbRemoteVideo('stats1'))!.views).toBe(43);

    // zweiter Ping desselben Zuschauers → Dedup: kein Zähler, keine Activity
    mockInbox.length = 0;
    await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}/view`,
      headers: { cookie },
    });
    expect((await dbRemoteVideo('stats1'))!.views).toBe(43);
    expect(mockInbox.find((a) => a.type === 'View')).toBeUndefined();
  });

  it('übernimmt das sensitive-Flag der Origin (NSFW)', async () => {
    mockOutboxVideos = [{ id: 'nsfw1', title: 'Remote NSFW', hls: `${mockUrl}/hls/nsfw1.m3u8` }];
    mockVideoSensitive.add('nsfw1');
    await backfill();
    const row = (await dbRemoteVideo('nsfw1'))!;
    expect(row.sensitive).toBe(true);
    // Abo-Feed serialisiert das Flag
    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/subscriptions/feed',
      headers: { cookie },
    });
    const item = feed
      .json()
      .items.find(
        (i: { remote: boolean; video: { title: string } }) =>
          i.remote && i.video.title === 'Remote NSFW',
      );
    expect(item).toBeDefined();
    expect(item.video.sensitive).toBe(true);
  });

  it('übernimmt Kapitel der Origin (hasParts) und serialisiert sie im Detail', async () => {
    mockOutboxVideos = [{ id: 'chap1', title: 'Kapitel Video', hls: `${mockUrl}/hls/chap1.m3u8` }];
    mockVideoChapters.set('chap1', [
      { name: 'Intro', startOffset: 0 },
      { name: 'Hauptteil', startOffset: 42 },
      { name: 'Fazit', startOffset: 90 },
    ]);
    await backfill();
    const remoteId = (await dbRemoteVideo('chap1'))!.id;
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-videos/${remoteId}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().chapters).toEqual([
      { start: 0, title: 'Intro' },
      { start: 42, title: 'Hauptteil' },
      { start: 90, title: 'Fazit' },
    ]);
    // Videos ohne hasParts haben ein leeres chapters-Array
    const stats = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}`,
      headers: { cookie },
    });
    expect(stats.json().chapters).toEqual([]);
  });

  it('Like/Dislike-Toggle föderiert als Person-Actor und pflegt Zähler', async () => {
    const post = (type: 'like' | 'dislike') =>
      app.inject({
        method: 'POST',
        url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}/reaction`,
        headers: { cookie },
        payload: { type },
      });

    // Like setzen
    mockInbox.length = 0;
    const like = await post('like');
    expect(like.statusCode).toBe(200);
    expect(like.json()).toMatchObject({ likesCount: 6, dislikesCount: 2, myReaction: 'like' });
    const likeAct = mockInbox.find((a) => a.type === 'Like');
    expect(likeAct).toBeDefined();
    expect(String(likeAct!.actor)).toContain('/ap/accounts/');
    expect(likeAct!.object).toBe(`${mockUrl}/videos/stats1`);

    // Wechsel auf Dislike → Undo(Like) + Dislike
    mockInbox.length = 0;
    const dislike = await post('dislike');
    expect(dislike.json()).toMatchObject({
      likesCount: 5,
      dislikesCount: 3,
      myReaction: 'dislike',
    });
    const undoLike = mockInbox.find((a) => a.type === 'Undo');
    expect(undoLike).toBeDefined();
    expect(mockInbox.some((a) => a.type === 'Dislike')).toBe(true);
    // Das eingebettete Objekt braucht eine gültige AP-URL als id — ohne sie
    // wirft PeerTube die ganze Undo-Activity im Inbox-Filter weg (und antwortet
    // trotzdem 204, das Zurücknehmen scheitert also lautlos). Und es muss
    // DIESELBE id sein wie beim Like, damit die Gegenstelle die Reaktion
    // darüber wiederfindet.
    const undoneLike = undoLike!.object as Record<string, unknown>;
    expect(undoneLike.type).toBe('Like');
    expect(String(undoneLike.id)).toMatch(/^https?:\/\/.+\/likes\/.+/);
    expect(undoneLike.id).toBe(likeAct!.id);

    // Dislike erneut → zurücknehmen (Undo), Zähler zurück
    mockInbox.length = 0;
    const undo = await post('dislike');
    expect(undo.json()).toMatchObject({ likesCount: 5, dislikesCount: 2, myReaction: null });
    expect(mockInbox.some((a) => a.type === 'Undo')).toBe(true);

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/remote-videos/${statsRemoteId}/reaction`,
      headers: { cookie },
    });
    expect(get.json().myReaction).toBeNull();
  });

  describe('Kommentare', () => {
    let cmtRemoteId: string;
    const commentsUrl = () => `/api/v1/subscriptions/remote-videos/${cmtRemoteId}/comments`;

    beforeAll(async () => {
      const t0 = Date.now() - 60_000;
      mockOutboxVideos = [
        { id: 'cmt1', title: 'Kommentar Video', hls: `${mockUrl}/hls/cmt1.m3u8` },
      ];
      mockVideoStats.set('cmt1', { views: 0, likes: 0, dislikes: 0, comments: 3 });
      mockVideoComments.set('cmt1', [
        {
          id: `${mockUrl}/comments/c1`,
          content: '<p>Erster!</p>',
          published: new Date(t0).toISOString(),
        },
        {
          id: `${mockUrl}/comments/c2`,
          content: '<p>Antwort auf den ersten</p>',
          inReplyTo: `${mockUrl}/comments/c1`,
          published: new Date(t0 + 1000).toISOString(),
        },
        {
          id: `${mockUrl}/comments/c3`,
          content: '<p>Noch <b>einer</b></p>',
          published: new Date(t0 + 2000).toISOString(),
        },
      ]);
      await backfill();
      cmtRemoteId = (await dbRemoteVideo('cmt1'))!.id;
    });

    it('synct Origin-Kommentare inkl. Ein-Ebenen-Threading und HTML-Strip', async () => {
      const res = await app.inject({ method: 'GET', url: commentsUrl() });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(3);
      // 2 Top-Level, neueste zuerst
      expect(body.items).toHaveLength(2);
      expect(body.items[0].text).toBe('Noch einer');
      expect(body.items[1].text).toBe('Erster!');
      // Antwort hängt am ersten Kommentar
      expect(body.items[1].replies).toHaveLength(1);
      expect(body.items[1].replies[0].text).toBe('Antwort auf den ersten');
      // gesyncte Origin-Kommentare sind als NICHT-lokal markiert
      expect(body.items[0].local).toBe(false);
    });

    it('eigener Kommentar geht als Create+Note an die Origin und ist dereferenzierbar', async () => {
      mockInbox.length = 0;
      const res = await app.inject({
        method: 'POST',
        url: commentsUrl(),
        headers: { cookie },
        payload: { text: 'Hallo Fediverse!' },
      });
      expect(res.statusCode).toBe(201);
      const created = res.json();
      expect(created.author.displayName).toBe('Fediversum');
      expect(created.parentId).toBeNull();
      expect(created.local).toBe(true);

      const create = mockInbox.find((a) => a.type === 'Create');
      expect(create).toBeDefined();
      expect(String(create!.actor)).toContain('/ap/accounts/');
      const note = create!.object as Record<string, unknown>;
      expect(note.type).toBe('Note');
      expect(String(note.content)).toContain('Hallo Fediverse!');
      expect(note.inReplyTo).toBe(`${mockUrl}/videos/cmt1`);

      // die Note ist für die Origin lokal abrufbar
      const noteRes = await app.inject({ method: 'GET', url: `/ap/comments/${created.id}` });
      expect(noteRes.statusCode).toBe(200);
      expect(noteRes.json().content).toContain('Hallo Fediverse!');

      // erscheint in der Liste, Zähler wächst
      const list = await app.inject({ method: 'GET', url: commentsUrl() });
      expect(list.json().total).toBe(4);
      expect(list.json().items.some((c: { text: string }) => c.text === 'Hallo Fediverse!')).toBe(
        true,
      );
    });

    it('Antwort auf gesyncten Kommentar nutzt dessen Note-URI als inReplyTo', async () => {
      const list = await app.inject({ method: 'GET', url: commentsUrl() });
      const first = list.json().items.find((c: { text: string }) => c.text === 'Erster!');
      expect(first).toBeDefined();

      mockInbox.length = 0;
      const res = await app.inject({
        method: 'POST',
        url: commentsUrl(),
        headers: { cookie },
        payload: { text: 'Meine Antwort', parentId: first.id },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().parentId).toBe(first.id);

      const create = mockInbox.find((a) => a.type === 'Create');
      const note = create!.object as Record<string, unknown>;
      expect(note.inReplyTo).toBe(`${mockUrl}/comments/c1`);

      const after = await app.inject({ method: 'GET', url: commentsUrl() });
      const parent = after.json().items.find((c: { text: string }) => c.text === 'Erster!');
      expect(parent.replies.some((r: { text: string }) => r.text === 'Meine Antwort')).toBe(true);
    });

    it('eigenen Kommentar löschen sendet Delete-Activity an die Origin', async () => {
      const list = await app.inject({ method: 'GET', url: commentsUrl() });
      const own = list.json().items.find((c: { text: string }) => c.text === 'Hallo Fediverse!');
      const before = list.json().total;

      mockInbox.length = 0;
      const res = await app.inject({
        method: 'DELETE',
        url: `${commentsUrl()}/${own.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const del = mockInbox.find((a) => a.type === 'Delete');
      expect(del).toBeDefined();
      expect(String(del!.actor)).toContain('/ap/accounts/');

      const after = await app.inject({ method: 'GET', url: commentsUrl() });
      expect(after.json().total).toBe(before - 1);
      expect(after.json().items.some((c: { text: string }) => c.text === 'Hallo Fediverse!')).toBe(
        false,
      );
    });

    it('gesyncte Origin-Kommentare sind lokal nicht löschbar (403, auch als Admin)', async () => {
      const list = await app.inject({ method: 'GET', url: commentsUrl() });
      const synced = list.json().items.find((c: { text: string }) => c.text === 'Noch einer');
      // cookie gehört dem ersten registrierten Nutzer → Admin
      const res = await app.inject({
        method: 'DELETE',
        url: `${commentsUrl()}/${synced.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('REMOTE_COMMENT');
    });
  });
});

// Die Gegenrichtung: unser Video ist die Quelle, das Engagement kommt von
// drüben. Vorher versandete beides — Likes/Kommentare fremder Instanzen wurden
// weder angenommen noch veröffentlicht.
describe('Eingehendes Engagement auf lokalen Videos', () => {
  let videoId: string;
  let videoUri: string;
  const noteUri = (n: string) => `${mockUrl}/comments/${n}`;

  async function localVideo(id: string) {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    return (await db.select().from(videos).where(eq(videos.id, id)).get())!;
  }

  beforeAll(async () => {
    videoId = await makeReadyPublicVideo('Video mit Fediverse-Publikum');
    videoUri = `http://localhost:5173/ap/videos/${videoId}`;
  });

  it('AP-Video-Objekt veröffentlicht Video-Art und Engagement-Collections', async () => {
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    const obj = res.json() as Record<string, unknown>;
    expect(obj.isShort).toBe(false);
    expect(obj.likes).toBe(`${videoUri}/likes`);
    expect(obj.dislikes).toBe(`${videoUri}/dislikes`);
    expect(obj.comments).toBe(`${videoUri}/comments`);
    // Zahlen direkt im Objekt — die Gegenstelle spart sich drei Fetches
    expect(obj.likesCount).toBe(0);
    expect(obj.commentsCount).toBe(0);
  });

  it('erlaubt Kommentare ausdrücklich (PeerTube liest nur commentsPolicy)', async () => {
    const res = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}` });
    const obj = res.json() as Record<string, unknown>;
    // 1 = ENABLED. Fehlt das Feld, zeigt PeerTube „Kommentare sind deaktiviert"
    // und lehnt eingehende Kommentare ab.
    expect(obj.commentsPolicy).toBe(1);
    expect(obj.commentsEnabled).toBe(true);
  });

  it('schickt lokale Likes als Activity an Follower-Instanzen', async () => {
    mockInbox.length = 0;
    const like = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    expect(like.statusCode).toBe(200);

    // Der Push läuft nebenher (das Reagieren wartet nicht auf das Netz)
    let likeId = '';
    await vi.waitFor(() => {
      const act = mockInbox.find((a) => a.type === 'Like');
      expect(act).toBeDefined();
      expect(act!.object).toBe(videoUri);
      expect(String(act!.actor)).toContain('/ap/accounts/');
      likeId = String(act!.id);
    });

    // Zurücknehmen → Undo
    mockInbox.length = 0;
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    await vi.waitFor(() => {
      const undo = mockInbox.find((a) => a.type === 'Undo');
      expect(undo).toBeDefined();
      const inner = undo!.object as Record<string, unknown>;
      expect(inner.type).toBe('Like');
      // Siehe oben: ohne id am inneren Objekt verwirft PeerTube das Undo still.
      expect(inner.id).toBe(likeId);
    });
  });
  it('nimmt Like/Dislike fremder Actors an und zählt sie mit', async () => {
    const like = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/likes/1`,
      type: 'Like',
      actor: mockActorUri(),
      object: videoUri,
    });
    expect(like.status).toBe(202);
    expect((await localVideo(videoId)).likesCount).toBe(1);

    // Collection meldet den Actor
    const col = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}/likes` });
    expect(col.json().totalItems).toBe(1);
    expect(col.json().orderedItems).toContain(mockActorUri());

    // Wechsel auf Dislike: eine Reaktion je Actor
    await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/dislikes/1`,
      type: 'Dislike',
      actor: mockActorUri(),
      object: videoUri,
    });
    const afterSwitch = await localVideo(videoId);
    expect(afterSwitch.likesCount).toBe(0);
    expect(afterSwitch.dislikesCount).toBe(1);

    // Undo nimmt sie zurück
    await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/undos/1`,
      type: 'Undo',
      actor: mockActorUri(),
      object: { type: 'Dislike', actor: mockActorUri(), object: videoUri },
    });
    expect((await localVideo(videoId)).dislikesCount).toBe(0);
  });

  it('ignoriert Likes, die ein fremder Signierer für einen anderen Actor schickt', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockUrl}/likes/fremd`,
      type: 'Like',
      // signiert wird mit dem Key von mockActorUri() — der Actor ist ein anderer
      actor: `${mockUrl}/actors/jemand-anderes`,
      object: videoUri,
    });
    expect(res.status).toBe(202);
    expect((await localVideo(videoId)).likesCount).toBe(0);
  });

  it('nimmt Kommentar-Notes an und zeigt sie mit Herkunfts-Instanz', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${noteUri('n1')}/activity`,
      type: 'Create',
      actor: mockActorUri(),
      object: {
        id: noteUri('n1'),
        type: 'Note',
        content: '<p>Grüße aus dem Fediverse!</p>',
        inReplyTo: videoUri,
        attributedTo: mockActorUri(),
        published: new Date().toISOString(),
      },
    });
    expect(res.status).toBe(202);

    const list = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/comments` });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.total).toBe(1);
    expect(body.items[0].text).toBe('Grüße aus dem Fediverse!');
    expect(body.items[0].author.displayName).toBe('Remote Kanal');
    expect(body.items[0].author.domain).toBe(new URL(mockUrl).host);
    expect((await localVideo(videoId)).commentsCount).toBe(1);
  });

  it('hängt Antworten an den richtigen Kommentar (eine Ebene)', async () => {
    await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${noteUri('n2')}/activity`,
      type: 'Create',
      actor: mockActorUri(),
      object: {
        id: noteUri('n2'),
        type: 'Note',
        content: '<p>Und eine Antwort darauf</p>',
        inReplyTo: noteUri('n1'),
        attributedTo: mockActorUri(),
        published: new Date().toISOString(),
      },
    });
    const list = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/comments` });
    const top = list.json().items.find((c: { text: string }) => c.text.startsWith('Grüße'));
    expect(top.replies).toHaveLength(1);
    expect(top.replies[0].text).toBe('Und eine Antwort darauf');
  });

  it('liefert den Thread als AP-Collection (Notes behalten ihre Original-URI)', async () => {
    const root = await app.inject({ method: 'GET', url: `/ap/videos/${videoId}/comments` });
    expect(root.json().type).toBe('OrderedCollection');
    expect(root.json().totalItems).toBe(2);
    expect(typeof root.json().first).toBe('string');

    const page = await app.inject({
      method: 'GET',
      url: `/ap/videos/${videoId}/comments?page=1`,
    });
    const items = page.json().orderedItems as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    // Chronologisch aufsteigend, damit der Empfänger Eltern vor Antworten sieht
    expect(items[0]!.id).toBe(noteUri('n1'));
    expect(items[1]!.inReplyTo).toBe(noteUri('n1'));
    expect(String(items[0]!.content)).toContain('Grüße aus dem Fediverse!');
  });

  it('lokale Kommentare sind als Note dereferenzierbar und gehen an Follower', async () => {
    mockInbox.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie },
      payload: { text: 'Antwort von der Heimatinstanz' },
    });
    expect(res.statusCode).toBe(201);
    const commentId = res.json().id as string;

    const note = await app.inject({ method: 'GET', url: `/ap/video-comments/${commentId}` });
    expect(note.statusCode).toBe(200);
    expect(note.json().type).toBe('Note');
    expect(String(note.json().content)).toContain('Antwort von der Heimatinstanz');
    expect(note.json().inReplyTo).toBe(videoUri);
    expect(String(note.json().attributedTo)).toContain('/ap/accounts/');

    // Der Mock folgt dem Kanal (früherer Test) → Create landet in seiner Inbox.
    // Der Push läuft bewusst nebenher (er darf das Kommentieren nicht bremsen).
    await vi.waitFor(() => {
      const create = mockInbox.find(
        (a) =>
          a.type === 'Create' &&
          String((a.object as Record<string, unknown>)?.content).includes('Heimatinstanz'),
      );
      expect(create).toBeDefined();
      expect(String((create!.object as Record<string, unknown>).inReplyTo)).toBe(videoUri);
    });
  });

  it('löscht einen föderierten Kommentar auf Delete des Autors (samt Antworten)', async () => {
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${noteUri('n1')}/delete`,
      type: 'Delete',
      actor: mockActorUri(),
      object: noteUri('n1'),
    });
    expect(res.status).toBe(202);
    const list = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/comments` });
    const texts = (list.json().items as Array<{ text: string }>).map((c) => c.text);
    expect(texts.some((t) => t.startsWith('Grüße'))).toBe(false);
    // Der eigene Kommentar bleibt, die Antwort auf n1 ist mit weg
    expect(texts).toContain('Antwort von der Heimatinstanz');
    expect((await localVideo(videoId)).commentsCount).toBe(1);
  });

  it('zählt View-Activities fremder Instanzen mit', async () => {
    const before = (await localVideo(videoId)).views;
    const res = await mockSend('/ap/inbox', {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${mockActorUri()}/views/1`,
      type: 'View',
      actor: mockActorUri(),
      object: videoUri,
    });
    expect(res.status).toBe(202);
    expect((await localVideo(videoId)).views).toBe(before + 1);
  });
});

// Mastodon rendert unsere Videos nicht selbst: es baut aus dem Link im Post
// eine Vorschaukarte und holt sich den Player über oEmbed-Discovery.
describe('Vorschaukarte / Embed-Player für Mastodon & Co.', () => {
  it('oEmbed liefert eine video-Karte mit iframe auf den Embed-Player', async () => {
    const videoId = await makeReadyPublicVideo('oEmbed Video');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?url=${encodeURIComponent(`http://localhost:5173/watch/${videoId}`)}`,
    });
    expect(res.statusCode).toBe(200);
    const card = res.json();
    // Mastodon zeigt nur bei type=video einen Play-Button in der Timeline
    expect(card.type).toBe('video');
    expect(card.html).toContain(`http://localhost:5173/embed/${videoId}`);
    expect(card.html).toContain('allowfullscreen');
    expect(card.width).toBeGreaterThan(0);
    expect(card.height).toBeGreaterThan(0);
    // Anbietername = Instanzname aus den Einstellungen, nicht die Software-Marke
    expect(typeof card.provider_name).toBe('string');
    expect(card.provider_url).toBe('http://localhost:5173');
  });

  it('Shorts bekommen eine hochkante Karte (9:16 statt gequetschtem 16:9)', async () => {
    const videoId = await makeReadyPublicVideo('Hochkant Short');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({ isShort: true, shortPreference: 'short', thumbnailPath: `videos/${videoId}/t.webp` })
      .where(eq(videos.id, videoId));

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?url=${encodeURIComponent(`http://localhost:5173/watch/${videoId}`)}`,
    });
    const card = res.json();
    expect(card.height).toBeGreaterThan(card.width);
    expect(card.width / card.height).toBeCloseTo(9 / 16, 2);
    // Short-Thumbnails sind ebenfalls hochkant (Runner: 720×1280)
    expect(card.thumbnail_width).toBe(720);
    expect(card.thumbnail_height).toBe(1280);
  });

  it('oEmbed gibt private Videos nicht preis', async () => {
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie },
      payload: { channelId, filename: 'geheim.mp4', title: 'Geheim' },
    });
    const id = draft.json().id as string;
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?url=${encodeURIComponent(`http://localhost:5173/watch/${id}`)}`,
    });
    expect(res.statusCode).toBe(404);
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
