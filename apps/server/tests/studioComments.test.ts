import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Studio → Kommentare: Kommentare zu den eigenen Videos, wahlweise auf einen
// Kanal eingeschränkt (die App öffnet die Liste aus Studio → Kanal).

let app: FastifyInstance;
let ownerCookie: string;
let viewerCookie: string;
let channelA: string;
let channelB: string;

async function readyVideo(channelId: string, title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id: string = draft.json().id;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now() })
    .where(eq(videos.id, id));
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'studio-owner@test.de',
      password: 'passwort123',
      displayName: 'Studio Owner',
    },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const viewer = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'studio-viewer@test.de',
      password: 'passwort123',
      displayName: 'Studio Viewer',
    },
  });
  viewerCookie = extractSessionCookie(viewer.headers['set-cookie']);

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelA = mine.json()[0].id;
  const second = await app.inject({
    method: 'POST',
    url: '/api/v1/channels',
    headers: { cookie: ownerCookie },
    payload: { name: 'Zweitkanal', handle: 'zweitkanal' },
  });
  channelB = second.json().id;

  for (const [channelId, title] of [
    [channelA, 'video-a'],
    [channelB, 'video-b'],
  ] as const) {
    const videoId = await readyVideo(channelId, title);
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: viewerCookie },
      payload: { text: `Kommentar zu ${title}` },
    });
    expect(comment.statusCode).toBe(201);
  }
});

afterAll(async () => {
  await app.close();
});

describe('GET /studio/comments', () => {
  it('liefert ohne Filter die Kommentare aller eigenen Kanäle', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/studio/comments',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(2);
  });

  it('schränkt mit channelId auf einen Kanal ein', async () => {
    const a = await app.inject({
      method: 'GET',
      url: `/api/v1/studio/comments?channelId=${channelA}`,
      headers: { cookie: ownerCookie },
    });
    expect(a.json().total).toBe(1);
    expect(a.json().items[0].video.title).toBe('video-a');

    const b = await app.inject({
      method: 'GET',
      url: `/api/v1/studio/comments?channelId=${channelB}`,
      headers: { cookie: ownerCookie },
    });
    expect(b.json().total).toBe(1);
    expect(b.json().items[0].video.title).toBe('video-b');
  });

  it('ein fremder Kanal ergibt eine leere Liste', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/studio/comments?channelId=${channelA}`,
      headers: { cookie: viewerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(0);
  });
});
