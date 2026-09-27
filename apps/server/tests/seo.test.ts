import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// robots.txt + Sitemaps (routes/seo.ts): In die Sitemap kommt nur, was ein Gast
// sehen darf — und Nutzertext landet sicher maskiert im XML.

let app: FastifyInstance;
let cookie: string;
let channelId: string;
const ids: Record<string, string> = {};

async function makeVideo(
  key: string,
  patch: Record<string, unknown>,
  title = `Video ${key}`,
): Promise<void> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${key}.mp4`, title },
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
      publishedAt: Date.now() - 60_000,
      durationSeconds: 125,
      thumbnailPath: `videos/${id}/thumbs/thumb-1.webp`,
      ...patch,
    })
    .where(eq(videos.id, id));
  ids[key] = id;
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'seo@test.de', password: 'passwort123', displayName: 'Suchkanal' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  channelId = mine.json()[0].id as string;

  await makeVideo('public', {}, 'Tom & Jerry <live> "Folge 1"');
  await makeVideo('short', { isShort: true, durationSeconds: 30 });
  await makeVideo('private', { visibility: 'private' });
  await makeVideo('unlisted', { visibility: 'unlisted' });
  await makeVideo('scheduled', { publishedAt: Date.now() + 86_400_000 });
  await makeVideo('processing', { status: 'processing' });
});

beforeEach(async () => {
  const { clearSeoCache } = await import('../src/routes/seo.js');
  clearSeoCache();
});

afterAll(async () => {
  await app.close();
});

describe('Suchmaschinen', () => {
  it('robots.txt sperrt API und Suche, erlaubt oEmbed, nennt die Sitemap', async () => {
    const res = await app.inject({ method: 'GET', url: '/robots.txt' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('Disallow: /api/');
    expect(res.body).toContain('Allow: /api/v1/oembed');
    expect(res.body).toContain('Disallow: /search');
    expect(res.body).toMatch(/^Sitemap: https?:\/\/.+\/sitemap\.xml$/m);
  });

  it('Sitemap-Index verweist auf Kanäle und Video-Seiten', async () => {
    const res = await app.inject({ method: 'GET', url: '/sitemap.xml' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<sitemapindex');
    expect(res.body).toContain('/sitemaps/channels.xml</loc>');
    expect(res.body).toContain('/sitemaps/videos/1.xml</loc>');
  });

  it('Video-Sitemap: nur was ein Gast sehen darf, Nutzertext maskiert', async () => {
    const res = await app.inject({ method: 'GET', url: '/sitemaps/videos/1.xml' });
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).toContain(`/watch/${ids.public}</loc>`);
    expect(body).toContain(`/shorts/${ids.short}</loc>`);
    for (const hidden of ['private', 'unlisted', 'scheduled', 'processing']) {
      expect(body, hidden).not.toContain(ids[hidden]!);
    }
    expect(body).toContain(
      '<video:title>Tom &amp; Jerry &lt;live&gt; &quot;Folge 1&quot;</video:title>',
    );
    expect(body).toMatch(
      /<video:thumbnail_loc>https?:\/\/[^<]+thumb-1\.webp<\/video:thumbnail_loc>/,
    );
    expect(body).toContain('<video:duration>125</video:duration>');
    expect(body).toContain(`/embed/${ids.public}</video:player_loc>`);
  });

  it('Kanal-Sitemap ohne eingeschränkte Kanäle; kaputte Seitenangabe → 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/sitemaps/channels.xml' });
    expect(res.body).toMatch(/\/channel\/@[a-z0-9-]+<\/loc>/);
    const { db } = await import('../src/db/index.js');
    const { channels } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(channels).set({ audience: 'private' }).where(eq(channels.id, channelId));
    const { clearSeoCache } = await import('../src/routes/seo.js');
    clearSeoCache();
    const hidden = await app.inject({ method: 'GET', url: '/sitemaps/channels.xml' });
    expect(hidden.body).not.toContain('/channel/@');
    const videosNow = await app.inject({ method: 'GET', url: '/sitemaps/videos/1.xml' });
    expect(videosNow.body).not.toContain(ids.public!);
    await db.update(channels).set({ audience: 'public' }).where(eq(channels.id, channelId));

    expect((await app.inject({ method: 'GET', url: '/sitemaps/videos/abc.xml' })).statusCode).toBe(
      404,
    );
  });
});
