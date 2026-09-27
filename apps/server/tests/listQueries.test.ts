import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Listen serialisieren ihre Videos gebündelt (toPublicVideos): Kanäle, Tags und
// Mitwirkende kommen in je EINER Abfrage, die Medien-Prüfung rechnet aus den
// schon geladenen Datensätzen. Vorher stellte die Startseite mit 24 Videos 49
// (Cache warm) bis 193 Abfragen (kalt) — und libsql hält bei jeder den ganzen
// Server an. Wächter: Die Zahl der Anweisungen je Anfrage darf nicht mit der
// Zahl der Einträge wachsen.
//
// Eigene Datei = eigene Datenbank: Der Bestand muss genau bekannt sein.

let app: FastifyInstance;
let owner: string;
let fan: string;
let fanId: string;
let channelId: string;
let handle: string;
let playlistId: string;
let created = 0;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

/** n fertige, öffentliche Videos mit Tags; der Fan hat sie angesehen und gesammelt. */
async function makeVideos(n: number): Promise<void> {
  const { db } = await import('../src/db/index.js');
  const { videos, watchHistory } = await import('../src/db/schema.js');
  const { setVideoTags } = await import('../src/services/videos.js');
  const { eq } = await import('drizzle-orm');
  for (let i = 0; i < n; i++) {
    const nr = created++;
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: owner },
      payload: { channelId, filename: `v${nr}.mp4`, title: `Messvideo ${nr}` },
    });
    const id = draft.json().id as string;
    await db
      .update(videos)
      .set({
        status: 'ready',
        visibility: 'public',
        publishedAt: Date.now() - nr * 60_000,
        durationSeconds: 300,
        thumbnailPath: `videos/${id}/thumb-1.webp`,
        hlsPath: `videos/${id}/master.m3u8`,
      })
      .where(eq(videos.id, id));
    await setVideoTags(id, ['messung', `thema${nr % 5}`]);
    await db.insert(watchHistory).values({
      userId: fanId,
      videoId: id,
      watchedAt: Date.now() - nr * 1000,
      positionSeconds: 60,
      durationSeconds: 300,
      completed: false,
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${playlistId}/videos`,
      headers: { cookie: fan },
      payload: { videoId: id },
    });
  }
}

const LISTS: { name: string; url: () => string; as: () => string | null }[] = [
  { name: 'Startseite (Gast)', url: () => '/api/v1/videos/feed?type=video', as: () => null },
  { name: 'Kanal', url: () => `/api/v1/channels/${handle}/videos`, as: () => null },
  { name: 'Tag', url: () => '/api/v1/tags/messung/videos', as: () => null },
  { name: 'Abo-Feed', url: () => '/api/v1/subscriptions/feed', as: () => fan },
  { name: 'Verlauf', url: () => '/api/v1/history', as: () => fan },
  { name: 'Weiterschauen', url: () => '/api/v1/videos/feed?feed=weiterschauen', as: () => fan },
  { name: 'Playlist', url: () => `/api/v1/playlists/${playlistId}`, as: () => fan },
  { name: 'Studio', url: () => '/api/v1/videos/mine', as: () => owner },
];

/** Anweisungen einer Anfrage — nach einem Aufwärmlauf (Einstellungen, Kategorien, Caches). */
async function measure(): Promise<Record<string, { statements: number; items: number }>> {
  const { statementCount } = await import('../src/db/index.js');
  const out: Record<string, { statements: number; items: number }> = {};
  for (const list of LISTS) {
    const cookie = list.as();
    const request = () =>
      app.inject({ method: 'GET', url: list.url(), headers: cookie ? { cookie } : {} });
    await request();
    const before = statementCount.value;
    const res = await request();
    expect(res.statusCode, list.name).toBe(200);
    const body = res.json() as { items?: unknown[]; entries?: unknown[] };
    out[list.name] = {
      statements: statementCount.value - before,
      items: (body.items ?? body.entries ?? []).length,
    };
  }
  return out;
}

beforeAll(async () => {
  app = await createTestApp();
  owner = await register('kanal@listen.test', 'Listenkanal');
  fan = await register('fan@listen.test', 'Listenfan');
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: owner },
  });
  channelId = mine.json()[0].id as string;
  handle = mine.json()[0].handle as string;
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: fan } });
  fanId = (me.json().user?.id ?? me.json().id) as string;
  await app.inject({
    method: 'POST',
    url: `/api/v1/subscriptions/channel/${channelId}`,
    headers: { cookie: fan },
  });
  const playlist = await app.inject({
    method: 'POST',
    url: '/api/v1/playlists',
    headers: { cookie: fan },
    payload: { title: 'Messliste', visibility: 'public' },
  });
  playlistId = playlist.json().id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Abfragen je Liste', () => {
  it('wachsen nicht mit der Zahl der Einträge', async () => {
    await makeVideos(2);
    const small = await measure();
    await makeVideos(22);
    const big = await measure();
    for (const { name } of LISTS) {
      expect(big[name]!.items, name).toBeGreaterThan(small[name]!.items);
      expect(
        big[name]!.statements,
        `${name}: ${small[name]!.items} vs. ${big[name]!.items} Einträge`,
      ).toBe(small[name]!.statements);
    }
  });
});
