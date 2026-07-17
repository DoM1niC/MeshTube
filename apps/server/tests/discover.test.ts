import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let channelId: string;

async function createReadyVideo(
  title: string,
  opts: { isShort?: boolean; tags?: string[]; visibility?: string } = {},
): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${id}`,
    headers: { cookie },
    payload: { visibility: opts.visibility ?? 'public', tags: opts.tags ?? [] },
  });
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', isShort: opts.isShort ?? false, publishedAt: Date.now() })
    .where(eq(videos.id, id));
  const { reindexVideo } = await import('../src/services/search.js');
  await reindexVideo(id);
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'feed@test.de', password: 'passwort123', displayName: 'Feeder' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
});

describe('Feed', () => {
  it('liefert nur öffentliche, fertige Videos — Shorts getrennt filterbar', async () => {
    const publicId = await createReadyVideo('Katzenvideo Compilation');
    const shortId = await createReadyVideo('Kurzer Clip', { isShort: true });
    const privateId = await createReadyVideo('Geheimes Video', { visibility: 'private' });

    const feed = await app.inject({ method: 'GET', url: '/api/v1/videos/feed' });
    const ids = feed.json().items.map((v: { id: string }) => v.id);
    expect(ids).toContain(publicId);
    expect(ids).toContain(shortId);
    expect(ids).not.toContain(privateId);

    const shortsOnly = await app.inject({ method: 'GET', url: '/api/v1/videos/feed?type=short' });
    const shortIds = shortsOnly.json().items.map((v: { id: string }) => v.id);
    expect(shortIds).toContain(shortId);
    expect(shortIds).not.toContain(publicId);
  });
});

describe('Suche (FTS5)', () => {
  it('findet Videos über Titel-Präfixe und Tags', async () => {
    const id = await createReadyVideo('Anleitung Holzregal bauen', { tags: ['heimwerken'] });

    const byTitle = await app.inject({ method: 'GET', url: '/api/v1/search?q=holzreg' });
    expect(byTitle.json().items.map((v: { id: string }) => v.id)).toContain(id);

    const byTag = await app.inject({ method: 'GET', url: '/api/v1/search?q=heimwerken' });
    expect(byTag.json().items.map((v: { id: string }) => v.id)).toContain(id);
  });

  it('liefert private Videos nie über die Suche', async () => {
    const id = await createReadyVideo('Streng vertrauliche Doku', { visibility: 'private' });
    const res = await app.inject({ method: 'GET', url: '/api/v1/search?q=vertraulich' });
    expect(res.json().items.map((v: { id: string }) => v.id)).not.toContain(id);
  });

  it('gelöschte Videos verschwinden aus dem Index', async () => {
    const id = await createReadyVideo('Fluechtiges Einhorn Video');
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/videos/${id}`,
      headers: { cookie },
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/search?q=einhorn' });
    expect(res.json().items.map((v: { id: string }) => v.id)).not.toContain(id);
  });
});

describe('Tag-Seiten', () => {
  it('listet öffentliche Videos zu einem Tag', async () => {
    const id = await createReadyVideo('Gaming Highlights', { tags: ['gaming'] });
    const res = await app.inject({ method: 'GET', url: '/api/v1/tags/gaming/videos' });
    expect(res.json().items.map((v: { id: string }) => v.id)).toContain(id);
  });
});

describe('Aufrufzähler', () => {
  it('zählt dedupliziert pro Zuschauer', async () => {
    const id = await createReadyVideo('View-Test Video');

    // gleicher Zuschauer zweimal → 1 View
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    // anderer (anonymer) Zuschauer → +1
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${id}/view`,
      headers: { 'user-agent': 'anderer-browser' },
      remoteAddress: '10.1.2.3',
    });

    const video = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(video.json().views).toBe(2);
  });

  it('private Videos können von Fremden nicht gezählt werden', async () => {
    const id = await createReadyVideo('Privater View-Test', { visibility: 'private' });
    const res = await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view` });
    expect(res.statusCode).toBe(404);
  });
});

describe('Related', () => {
  it('liefert weitere Videos ohne das aktuelle', async () => {
    const a = await createReadyVideo('Related A');
    await createReadyVideo('Related B');
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${a}/related` });
    const ids = res.json().items.map((v: { id: string }) => v.id);
    expect(ids).not.toContain(a);
    expect(ids.length).toBeGreaterThan(0);
  });
});
