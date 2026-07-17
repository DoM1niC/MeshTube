import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let outsiderCookie: string;
let channelId: string;
let videoId: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

beforeAll(async () => {
  app = await createTestApp();
  ownerCookie = await register('owner@stats.de', 'Owner');
  outsiderCookie = await register('outsider@stats.de', 'Outsider');
  channelId = (
    await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie: ownerCookie } })
  ).json()[0].id;

  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: 'stat.mp4', title: 'Stat Video' },
  });
  videoId = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now(), views: 5, likesCount: 2 })
    .where(eq(videos.id, videoId));

  // Ein Aufruf → watch_history-Eintrag (Basis für Zuschauer-Statistik)
  await app.inject({
    method: 'POST',
    url: `/api/v1/videos/${videoId}/view`,
    headers: { cookie: ownerCookie },
  });
});

afterAll(async () => {
  await app.close();
});

describe('Statistiken', () => {
  it('liefert Kanal-Statistiken für den Inhaber', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/analytics`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totals.views).toBeGreaterThanOrEqual(5);
    expect(body.totals.likes).toBeGreaterThanOrEqual(2);
    expect(body.activity).toHaveLength(28); // 28-Tage-Reihe
    expect(body.topVideos.some((v: { id: string }) => v.id === videoId)).toBe(true);
  });

  it('liefert Video-Statistiken mit Zuschauer-Aggregat', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/analytics`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.views).toBeGreaterThanOrEqual(5); // 5 gesetzt + 1 durch den View-Ping
    expect(body.viewers).toBeGreaterThanOrEqual(1); // ein Verlaufseintrag
    expect(body.activity).toHaveLength(28);
  });

  it('verweigert Statistiken für Fremde (403)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/analytics`,
      headers: { cookie: outsiderCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it('erfordert Authentifizierung', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/analytics` });
    expect(res.statusCode).toBe(401);
  });
});
