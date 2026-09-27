import { randomUUID } from 'node:crypto';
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
    await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    })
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
    .set({
      status: 'ready',
      visibility: 'public',
      publishedAt: Date.now(),
      views: 5,
      likesCount: 2,
    })
    .where(eq(videos.id, videoId));

  // Ein Aufruf → watch_history-Eintrag (Basis für Zuschauer-Statistik)
  await app.inject({
    method: 'POST',
    url: `/api/v1/videos/${videoId}/view`,
    headers: { cookie: ownerCookie },
  });

  // Livestream + eine Chat-Nachricht anlegen (für die Livestream-Statistik).
  // db/eq sind oben bereits importiert.
  const { liveStreams, chatMessages, users } = await import('../src/db/schema.js');
  const now = Date.now();
  const streamId = randomUUID();
  await db.insert(liveStreams).values({
    id: streamId,
    channelId,
    status: 'offline',
    startedAt: now - 3600_000,
    endedAt: now,
    createdAt: now,
  });
  const ownerUserId = (await db
    .select()
    .from(users)
    .where(eq(users.email, 'owner@stats.de'))
    .get())!.id;
  await db
    .insert(chatMessages)
    .values({ id: randomUUID(), streamId, userId: ownerUserId, text: 'Hi', createdAt: now });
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

  it('liefert Zeitreihen für verschiedene Zeiträume (Tag/Woche/Monat)', async () => {
    const fetchRange = async (range: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/channels/${channelId}/analytics?range=${range}`,
        headers: { cookie: ownerCookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json();
    };

    const week = await fetchRange('7d');
    expect(week.activity).toHaveLength(7);
    expect(week.range).toMatchObject({ key: '7d', bucket: 'day' });

    // 90 Tage werden zu Wochen verdichtet — sonst wären es 90 Striche
    const quarter = await fetchRange('90d');
    expect(quarter.range.bucket).toBe('week');
    expect(quarter.activity.length).toBeLessThanOrEqual(14);
    expect(quarter.activity.length).toBeGreaterThanOrEqual(12);

    // 12 Monate → Monatsbuckets
    const year = await fetchRange('12m');
    expect(year.range.bucket).toBe('month');
    expect(year.activity.length).toBeLessThanOrEqual(13);

    // Zeitraum-Summe passt zur ausgelieferten Reihe
    const sum = (year.activity as Array<{ views: number }>).reduce((n, p) => n + p.views, 0);
    expect(year.range.views).toBe(sum);

    // "gesamt" reicht bis zum ersten Datenpunkt
    const all = await fetchRange('all');
    expect(all.range.key).toBe('all');
    expect(all.activity.length).toBeGreaterThanOrEqual(1);
  });

  it('lehnt unbekannte Zeiträume ab (400)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/analytics?range=seit-immer`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it('liefert Livestream-Aktivität (Chat) im Kanal-Report', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/analytics`,
      headers: { cookie: ownerCookie },
    });
    const ls = res.json().livestream;
    expect(ls).not.toBeNull();
    expect(ls.totalMessages).toBeGreaterThanOrEqual(1);
    expect(ls.chatActivity).toHaveLength(28);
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

  it('liefert instanzweite Statistiken für Admins', async () => {
    // owner@stats.de ist als erster registrierter Nutzer Admin
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totals.views).toBeGreaterThanOrEqual(5);
    expect(body.totals.channels).toBeGreaterThanOrEqual(1);
    expect(body.activity).toHaveLength(28);
    expect(Array.isArray(body.topChannels)).toBe(true);
  });

  it('verweigert instanzweite Statistiken für Nicht-Admins (403)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics',
      headers: { cookie: outsiderCookie },
    });
    expect(res.statusCode).toBe(403);
  });
});
