import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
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

// Fertiges, veröffentlichtes Video (kein Runner im Test)
async function makeVideo(title: string): Promise<string> {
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
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now(), durationSeconds: 6000 })
    .where(eq(videos.id, id));
  return id;
}

async function activity(url: string): Promise<{ views: number; watchSeconds: number }> {
  const res = await app.inject({ method: 'GET', url, headers: { cookie } });
  expect(res.statusCode).toBe(200);
  const rows = res.json().activity as { views: number; watchSeconds: number }[];
  // über die 28-Tage-Reihe summieren (robust gegen Tagesgrenze)
  return rows.reduce(
    (acc, p) => ({ views: acc.views + p.views, watchSeconds: acc.watchSeconds + p.watchSeconds }),
    { views: 0, watchSeconds: 0 },
  );
}

beforeAll(async () => {
  app = await createTestApp();
  cookie = await register('creator@daily.de', 'Creator');
  const ch = await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie } });
  channelId = ch.json()[0].id as string;
  videoId = await makeVideo('Daily A');
});

afterAll(async () => {
  await app.close();
});

describe('Präzise Tages-Statistik (video_stats_daily)', () => {
  it('zählt einen Aufruf und akkumuliert Vorwärts-Wiedergabezeit', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/view`,
      headers: { cookie },
    });
    // 0 → 40 (Delta 40), dann 40 → 90 (Delta 50) ⇒ 90 s Wiedergabezeit
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/progress`,
      headers: { cookie },
      payload: { position: 40, duration: 6000 },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/progress`,
      headers: { cookie },
      payload: { position: 90, duration: 6000 },
    });

    const a = await activity(`/api/v1/videos/${videoId}/analytics`);
    expect(a.views).toBeGreaterThanOrEqual(1);
    expect(a.watchSeconds).toBe(90);
  });

  it('ignoriert Rückwärts-Sprünge (kein negativer Beitrag)', async () => {
    // zurück auf 10 → Delta negativ, darf nichts abziehen
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/progress`,
      headers: { cookie },
      payload: { position: 10, duration: 6000 },
    });
    const a = await activity(`/api/v1/videos/${videoId}/analytics`);
    expect(a.watchSeconds).toBe(90); // unverändert
  });

  it('deckelt große Vorwärts-Sprünge (Seek) auf den Maximal-Delta', async () => {
    const v2 = await makeVideo('Daily Seek');
    // ein einziger Sprung von 0 → 5000 darf nicht als 5000 s zählen
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${v2}/progress`,
      headers: { cookie },
      payload: { position: 5000, duration: 6000 },
    });
    const a = await activity(`/api/v1/videos/${v2}/analytics`);
    expect(a.watchSeconds).toBe(60); // MAX_WATCH_DELTA
  });

  it('aggregiert die Kanal-Zeitreihe über alle Videos', async () => {
    const a = await activity(`/api/v1/channels/${channelId}/analytics`);
    expect(a.watchSeconds).toBe(150); // 90 (Daily A) + 60 (Daily Seek)
    expect(a.views).toBeGreaterThanOrEqual(1);
  });
});
