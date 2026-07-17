import { createServer, type Server } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

function mockActorUri(): string {
  return `${mockUrl}/actor`;
}

async function startMockRemote(): Promise<void> {
  const { generateRsaKeyPair } = await import('../src/lib/httpSignature.js');
  mockKeys = generateRsaKeyPair();
  mock = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/actor') {
      res.writeHead(200, { 'content-type': 'application/activity+json' });
      res.end(
        JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: mockActorUri(),
          type: 'Group',
          preferredUsername: 'remotekanal',
          name: 'Remote Kanal',
          inbox: `${mockUrl}/inbox`,
          publicKey: {
            id: `${mockActorUri()}#main-key`,
            owner: mockActorUri(),
            publicKeyPem: mockKeys.publicKeyPem,
          },
        }),
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/inbox') {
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
