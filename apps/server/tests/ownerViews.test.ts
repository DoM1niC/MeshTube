import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let channelId: string;

async function videoViews(id: string): Promise<number> {
  const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}`, headers: { cookie } });
  return res.json().views as number;
}

// Fertiges, veröffentlichtes Video (kein Runner im Test)
async function makeVideo(title: string, isShort = false): Promise<string> {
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
      durationSeconds: isShort ? 30 : 120,
      isShort,
    })
    .where(eq(videos.id, id));
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'owner@views.de', password: 'passwort123', displayName: 'OwnerViews' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const ch = await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie } });
  channelId = ch.json()[0].id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Aufrufe des Kanal-Inhabers', () => {
  it('zählt den eigenen Aufruf auf dem eigenen Video', async () => {
    const id = await makeVideo('Eigenes Video');
    expect(await videoViews(id)).toBe(0);
    const ping = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${id}/view`,
      headers: { cookie },
    });
    expect(ping.statusCode).toBe(200);
    expect(await videoViews(id)).toBe(1);
  });

  it('dedupliziert wiederholte eigene Aufrufe (6-h-Fenster)', async () => {
    const id = await makeVideo('Eigenes Video 2');
    for (let i = 0; i < 3; i++) {
      await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    }
    expect(await videoViews(id)).toBe(1); // nur der erste zählt
  });

  it('zählt den eigenen Aufruf auch bei eigenen Shorts', async () => {
    const id = await makeVideo('Eigener Short', true);
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    expect(await videoViews(id)).toBe(1);
  });
});
