import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let creatorCookie: string; // erster Nutzer (Admin) — Kanal, dessen Video blockiert wird
let viewerCookie: string; // blockierender Zuschauer
let creatorChannel: string;
let videoId: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannel(cookie: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json()[0].id as string;
}

async function makeVideo(cookie: string, channelId: string, title: string): Promise<string> {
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
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now(), durationSeconds: 120 })
    .where(eq(videos.id, id));
  return id;
}

async function feedVideoIds(cookie: string): Promise<string[]> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/videos/feed?type=video',
    headers: { cookie },
  });
  return (res.json().items as { id: string }[]).map((v) => v.id);
}

beforeAll(async () => {
  app = await createTestApp();
  creatorCookie = await register('creator@block.de', 'Creator');
  viewerCookie = await register('viewer@block.de', 'Viewer');
  creatorChannel = await myChannel(creatorCookie);
  videoId = await makeVideo(creatorCookie, creatorChannel, 'Block-Video');
});

afterAll(async () => {
  await app.close();
});

describe('Kanäle blockieren', () => {
  it('blendet Videos blockierter Kanäle aus dem Feed aus (nur für den blockierenden Nutzer)', async () => {
    expect(await feedVideoIds(viewerCookie)).toContain(videoId);

    const block = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/blocked-channels',
      headers: { cookie: viewerCookie },
      payload: { channelId: creatorChannel },
    });
    expect(block.statusCode).toBe(200);
    // Liste enthält den Kanal
    expect((block.json() as { id: string }[]).some((c) => c.id === creatorChannel)).toBe(true);

    // aus dem Feed des Blockierenden verschwunden …
    expect(await feedVideoIds(viewerCookie)).not.toContain(videoId);
    // … aber andere (hier der Creator) sehen es weiterhin
    expect(await feedVideoIds(creatorCookie)).toContain(videoId);
  });

  it('ist idempotent und gibt Kanäle wieder frei', async () => {
    // zweites Blockieren ändert nichts (kein Duplikat)
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/blocked-channels',
      headers: { cookie: viewerCookie },
      payload: { channelId: creatorChannel },
    });
    expect((again.json() as { id: string }[]).filter((c) => c.id === creatorChannel)).toHaveLength(
      1,
    );

    const unblock = await app.inject({
      method: 'DELETE',
      url: '/api/v1/users/me/blocked-channels',
      headers: { cookie: viewerCookie },
      payload: { channelId: creatorChannel },
    });
    expect(unblock.statusCode).toBe(200);
    expect(unblock.json()).toHaveLength(0);
    // wieder sichtbar
    expect(await feedVideoIds(viewerCookie)).toContain(videoId);
  });

  it('lehnt Anfragen ohne channelId/remoteActorId ab', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/blocked-channels',
      headers: { cookie: viewerCookie },
      payload: {},
    });
    expect(bad.statusCode).toBe(400);
  });
});
