// Suchmaschinen: robots.txt und Sitemaps (mit Video-Erweiterung).
//
// Ohne sie fanden Suchmaschinen Videos nur über Links — und nichts hielt
// Crawler von /api/ oder /search fern, also genau von den teuersten Abfragen
// (Feeds rechnen je Aufruf über den ganzen Katalog). Aufgeführt wird nur, was
// ein Gast sehen darf: öffentlich, fertig, veröffentlicht, Kanal öffentlich und
// nicht gesperrt. Föderierte Videos nicht — ihre kanonische Seite ist drüben.
import type { FastifyPluginAsync } from 'fastify';
import { and, count, desc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channels, videos } from '../db/schema.js';
import { env } from '../env.js';
import { mediaUrl } from '../services/media.js';

/** Suchmaschinen erlauben 50 000 URLs je Datei; kleiner = schneller erzeugt. */
const VIDEOS_PER_SITEMAP = 10_000;
/** Eine Stunde: neue Videos erscheinen zeitnah, Crawler-Wellen kosten nichts. */
const CACHE_MS = 60 * 60 * 1000;

const cache = new Map<string, { body: string; at: number }>();

async function cached(key: string, build: () => Promise<string>): Promise<string> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  const body = await build();
  cache.set(key, { body, at: Date.now() });
  return body;
}

/** Für Tests: Zwischenspeicher leeren. */
export function clearSeoCache(): void {
  cache.clear();
}

const XML_ESCAPES: Record<string, string> = {
  '<': '&lt;',
  '>': '&gt;',
  '&': '&amp;',
  "'": '&apos;',
  '"': '&quot;',
};

/** Nutzertext sicher ins XML: Sonderzeichen maskieren, Steuerzeichen raus. */
function xml(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- XML 1.0 verbietet diese Zeichen
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/[<>&'"]/g, (c) => XML_ESCAPES[c]!)
  );
}

function base(): string {
  return env.PUBLIC_BASE_URL.replace(/\/$/, '');
}

function absolute(url: string | null): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `${base()}${url}`;
}

/** Was ein Gast sehen darf — dieselben Regeln wie Feed und Kanalseite. */
function guestVisible(now: number) {
  return and(
    eq(videos.status, 'ready'),
    eq(videos.visibility, 'public'),
    isNotNull(videos.publishedAt),
    lte(videos.publishedAt, now),
    eq(channels.audience, 'public'),
    isNull(channels.bannedAt),
  );
}

async function videoSitemapCount(now: number): Promise<number> {
  const row = await db
    .select({ n: count() })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(guestVisible(now))
    .get();
  return Math.max(1, Math.ceil((row?.n ?? 0) / VIDEOS_PER_SITEMAP));
}

const seoRoutes: FastifyPluginAsync = async (app) => {
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain; charset=utf-8').header('cache-control', 'public, max-age=3600');
    return [
      'User-agent: *',
      // Maschinen-Schnittstellen und endlose URL-Räume (Suche mit beliebigen Begriffen)
      'Disallow: /api/',
      // oEmbed brauchen Link-Vorschauen (Mastodon & Co.)
      'Allow: /api/v1/oembed',
      'Disallow: /search',
      'Disallow: /studio',
      'Disallow: /admin',
      'Disallow: /settings',
      'Disallow: /upload',
      'Disallow: /party/',
      'Disallow: /tv',
      '',
      `Sitemap: ${base()}/sitemap.xml`,
      '',
    ].join('\n');
  });

  app.get('/sitemap.xml', async (_req, reply) => {
    const body = await cached('index', async () => {
      const pages = await videoSitemapCount(Date.now());
      const entries = [
        `${base()}/sitemaps/channels.xml`,
        ...Array.from({ length: pages }, (_, i) => `${base()}/sitemaps/videos/${i + 1}.xml`),
      ];
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        ...entries.map((loc) => `  <sitemap><loc>${xml(loc)}</loc></sitemap>`),
        '</sitemapindex>',
        '',
      ].join('\n');
    });
    return reply
      .type('application/xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(body);
  });

  app.get('/sitemaps/channels.xml', async (_req, reply) => {
    const body = await cached('channels', async () => {
      const rows = await db
        .select({ handle: channels.handle })
        .from(channels)
        .where(and(eq(channels.audience, 'public'), isNull(channels.bannedAt)))
        .orderBy(channels.handle)
        .all();
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        ...rows.map((c) => `  <url><loc>${xml(`${base()}/channel/@${c.handle}`)}</loc></url>`),
        '</urlset>',
        '',
      ].join('\n');
    });
    return reply
      .type('application/xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(body);
  });

  app.get('/sitemaps/videos/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const page = Number(/^(\d+)\.xml$/.exec(file)?.[1]);
    if (!Number.isInteger(page) || page < 1) return reply.code(404).send();
    const body = await cached(`videos-${page}`, async () => {
      const now = Date.now();
      const rows = await db
        .select({ video: videos, channel: { handle: channels.handle, name: channels.name } })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(guestVisible(now))
        .orderBy(desc(videos.publishedAt), desc(videos.id))
        .limit(VIDEOS_PER_SITEMAP)
        .offset((page - 1) * VIDEOS_PER_SITEMAP)
        .all();
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
        '        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
        ...rows.map(({ video: v, channel: c }) => {
          const path = v.isShort ? `/shorts/${v.id}` : `/watch/${v.id}`;
          const thumb = absolute(mediaUrl(v.thumbnailPath));
          const lines = [
            '  <url>',
            `    <loc>${xml(base() + path)}</loc>`,
            `    <lastmod>${new Date(v.updatedAt ?? v.publishedAt!).toISOString()}</lastmod>`,
          ];
          // Ohne Vorschaubild nimmt keine Suchmaschine den Video-Eintrag an
          if (thumb) {
            const description = (v.description.trim() || v.title).slice(0, 2048);
            lines.push(
              '    <video:video>',
              `      <video:thumbnail_loc>${xml(thumb)}</video:thumbnail_loc>`,
              `      <video:title>${xml(v.title)}</video:title>`,
              `      <video:description>${xml(description)}</video:description>`,
              `      <video:player_loc>${xml(`${base()}/embed/${v.id}`)}</video:player_loc>`,
              ...(v.durationSeconds
                ? [
                    `      <video:duration>${Math.min(28_800, Math.max(1, Math.round(v.durationSeconds)))}</video:duration>`,
                  ]
                : []),
              `      <video:publication_date>${new Date(v.publishedAt!).toISOString()}</video:publication_date>`,
              `      <video:family_friendly>${v.sensitiveType ? 'no' : 'yes'}</video:family_friendly>`,
              `      <video:uploader info="${xml(`${base()}/channel/@${c.handle}`)}">${xml(c.name)}</video:uploader>`,
              '    </video:video>',
            );
          }
          lines.push('  </url>');
          return lines.join('\n');
        }),
        '</urlset>',
        '',
      ].join('\n');
    });
    return reply
      .type('application/xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(body);
  });
};

export default seoRoutes;
