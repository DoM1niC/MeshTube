import type { SensitiveType } from '@meshtube/shared';
import { and, desc, isNull, like, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, searchQueries } from '../db/schema.js';
import { canViewChannel, channelViewableSql, type Viewer } from './channelAccess.js';
import { findChannelById, toPublicChannel } from './channels.js';
import type { DbUser } from './users.js';
import type { DbVideo } from './videos.js';

// Pflegt den FTS5-Index (videos_fts). Bewusst hinter diesem Interface gekapselt,
// damit Phase 9 auf PostgreSQL-tsvector wechseln kann, ohne Aufrufer anzufassen.

export async function reindexVideo(videoId: string): Promise<void> {
  const { findVideoById, getVideoTags } = await import('./videos.js');
  await db.run(sql`DELETE FROM videos_fts WHERE video_id = ${videoId}`);
  const video = await findVideoById(videoId);
  if (!video) return;
  const channel = await findChannelById(video.channelId);
  const tags = (await getVideoTags(videoId)).join(' ');
  await db.run(
    sql`INSERT INTO videos_fts (video_id, title, description, tags, channel_name)
        VALUES (${videoId}, ${video.title}, ${video.description}, ${tags}, ${channel?.name ?? ''})`,
  );
}

export async function removeFromIndex(videoId: string): Promise<void> {
  await db.run(sql`DELETE FROM videos_fts WHERE video_id = ${videoId}`);
}

// Backfill beim Serverstart: Videos, die vor Einführung der Suche angelegt
// wurden (oder nach einem Index-Verlust), nachträglich indexieren.
export async function backfillSearchIndex(): Promise<number> {
  const missing = await db.all<{ id: string }>(
    sql`SELECT v.id FROM videos v LEFT JOIN videos_fts f ON f.video_id = v.id
        WHERE f.video_id IS NULL`,
  );
  for (const row of missing) await reindexVideo(row.id);
  return missing.length;
}

export async function reindexChannelVideos(channelId: string): Promise<void> {
  const rows = await db.all<{ id: string }>(
    sql`SELECT id FROM videos WHERE channel_id = ${channelId}`,
  );
  for (const row of rows) await reindexVideo(row.id);
}

// Nutzereingabe → FTS5-MATCH-Ausdruck (Präfixsuche pro Token, implizites AND)
function buildMatchQuery(query: string): string | null {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

// Suchfilter (Suchseite): Dauer-Klassen, Upload-Zeitraum, Kategorie-Slug
export type SearchDurationFilter = 'kurz' | 'mittel' | 'lang';
export type SearchDateFilter = 'heute' | 'woche' | 'monat' | 'jahr';

const DATE_FILTER_MS: Record<SearchDateFilter, number> = {
  heute: 24 * 60 * 60 * 1000,
  woche: 7 * 24 * 60 * 60 * 1000,
  monat: 30 * 24 * 60 * 60 * 1000,
  jahr: 365 * 24 * 60 * 60 * 1000,
};

function matchesDuration(seconds: number | null, filter: SearchDurationFilter): boolean {
  if (seconds === null) return false;
  if (filter === 'kurz') return seconds < 4 * 60;
  if (filter === 'mittel') return seconds >= 4 * 60 && seconds <= 20 * 60;
  return seconds > 20 * 60;
}

export async function searchVideos(
  query: string,
  opts: {
    type?: 'video' | 'short';
    limit?: number;
    hidden?: SensitiveType[];
    duration?: SearchDurationFilter;
    date?: SearchDateFilter;
    /** Kategorie-Slug; unbekannter Slug ⇒ leeres Ergebnis */
    category?: string;
    /** vom Suchenden blockierte Kanal-IDs */
    blockedIds?: string[];
    /** Ergebnis-Reihenfolge (Default: FTS-Relevanz) */
    sort?: 'relevance' | 'newest' | 'popular';
    /** Zuschauer für die Kanal-Sichtbarkeit (audience) */
    viewer?: Viewer;
  } = {},
): Promise<PublicVideo[]> {
  const hidden = opts.hidden ?? [];
  const blockedSet = new Set(opts.blockedIds ?? []);
  const match = buildMatchQuery(query);
  if (!match) return [];

  // Kategorie-Slug einmalig auflösen (nicht pro Treffer)
  let categoryId: string | null = null;
  if (opts.category) {
    const { findCategoryBySlug } = await import('./categories.js');
    const cat = await findCategoryBySlug(opts.category);
    if (!cat) return [];
    categoryId = cat.id;
  }

  // ORDER BY rank ⇒ echte FTS5-Relevanz (bm25), beste Treffer zuerst.
  const hits = await db.all<{ video_id: string }>(
    sql`SELECT video_id FROM videos_fts WHERE videos_fts MATCH ${match} ORDER BY rank LIMIT 100`,
  );
  if (hits.length === 0) return [];

  const { findVideoById, toPublicVideos } = await import('./videos.js');
  const limit = Math.min(opts.limit ?? 24, 50);
  const sort = opts.sort ?? 'relevance';
  const now = Date.now();
  const minPublished = opts.date ? now - DATE_FILTER_MS[opts.date] : null;
  const matched: DbVideo[] = [];

  // Sichtbare Treffer sammeln (Reihenfolge zunächst FTS-Relevanz), Sichtbarkeit/
  // Filter serverseitig erzwingen. Bei 'relevance' reicht die Top-`limit`-Menge
  // (früher Abbruch spart DB-Roundtrips); newest/popular brauchen alle Treffer.
  for (const hit of hits) {
    if (sort === 'relevance' && matched.length >= limit) break;
    const video = await findVideoById(hit.video_id);
    if (!video) continue;
    if (video.visibility !== 'public' || video.status !== 'ready') continue;
    if (video.publishedAt !== null && video.publishedAt > now) continue;
    if (opts.type === 'short' && !video.isShort) continue;
    if (opts.type === 'video' && video.isShort) continue;
    // vom Suchenden blockierte Kanäle raus
    if (blockedSet.has(video.channelId)) continue;
    // Suchfilter: Zeitraum / Dauer / Kategorie
    if (minPublished !== null && (video.publishedAt ?? video.createdAt) < minPublished) continue;
    if (opts.duration && !matchesDuration(video.durationSeconds, opts.duration)) continue;
    if (categoryId !== null && video.categoryId !== categoryId) continue;
    // „Verstecken"-Richtlinie des Suchenden
    if (video.sensitiveType !== null && hidden.includes(video.sensitiveType)) continue;
    // Videos gesperrter Kanäle nicht ausliefern
    const channel = await findChannelById(video.channelId);
    if (channel?.bannedAt != null) continue;
    // Kanal-Sichtbarkeit (private/registered/circle) für den Suchenden erzwingen
    if (!channel || !(await canViewChannel(channel, opts.viewer ?? null))) continue;
    matched.push(video);
  }

  // Sortierung. Hinweis: newest/popular sortieren nur innerhalb der Top-100-
  // FTS-Treffer (LIMIT 100 oben), nicht über den gesamten Korpus.
  if (sort === 'newest') {
    matched.sort((a, b) => (b.publishedAt ?? b.createdAt) - (a.publishedAt ?? a.createdAt));
  } else if (sort === 'popular') {
    matched.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  }
  // Serialisieren erst nach dem Slicen (spart Hydration für abgeschnittene Treffer)
  return toPublicVideos(matched.slice(0, limit).map((video) => ({ video })));
}

// Kanal-Suche bewusst ohne FTS (Phase 9 = PostgreSQL): LIKE auf lower(name/handle)
// funktioniert in beiden Dialekten identisch.
export async function searchChannels(
  query: string,
  limit = 6,
  // Voller Nutzer (nicht nur Viewer): der Video-Zähler unten braucht die
  // Sensitiv-Einstellungen, damit er exakt so filtert wie die Kanalseite.
  viewer: DbUser | null = null,
): Promise<PublicChannel[]> {
  const normalized = normalizeSearchQuery(query);
  if (!normalized) return [];
  const pattern = `%${normalized}%`;
  const rows = await db
    .select()
    .from(channels)
    .where(
      and(
        isNull(channels.bannedAt),
        // nicht-öffentliche Kanäle nur für Berechtigte in der Kanal-Suche
        channelViewableSql(viewer),
        or(
          like(sql`lower(${channels.name})`, pattern),
          like(sql`lower(${channels.handle})`, pattern),
        ),
      ),
    )
    .orderBy(channels.name)
    .limit(Math.min(Math.max(limit, 1), 24))
    .all();
  // Zähler exakt wie auf der Kanalseite — sonst wirbt der Suchtreffer mit „265
  // Videos" und die verlinkte Seite zeigt 0 (und die Differenz verriete, wie
  // viele private/ungelistete Videos ein Kanal hat).
  const { countChannelVideos } = await import('./videos.js');
  return Promise.all(
    rows.map(async (c) => toPublicChannel(c, await countChannelVideos(c, viewer))),
  );
}

// trim, lowercase, Mehrfach-Whitespace zu einem Leerzeichen — eine Schreibweise pro Query
export function normalizeSearchQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

// Zählt eine erfolgreiche Suche für „meistgesucht". Aufrufer stellt sicher,
// dass es Treffer gab; Längenregel (2–100) filtert Einbuchstaben-Müll.
export async function trackSearchQuery(raw: string): Promise<void> {
  const normalized = normalizeSearchQuery(raw);
  if (normalized.length < 2 || normalized.length > 100) return;
  const now = Date.now();
  await db
    .insert(searchQueries)
    .values({ id: uuidv7(), query: normalized, count: 1, lastSearchedAt: now })
    .onConflictDoUpdate({
      target: searchQueries.query,
      set: { count: sql`${searchQueries.count} + 1`, lastSearchedAt: now },
    });
}

// Meistgesuchte Begriffe; mit Präfix eingeschränkt (für die Suchbox-Vorschläge)
export async function suggestSearchQueries(prefix: string, limit: number): Promise<string[]> {
  const normalized = normalizeSearchQuery(prefix);
  const rows = await db
    .select({ query: searchQueries.query })
    .from(searchQueries)
    .where(normalized ? like(searchQueries.query, `${normalized}%`) : undefined)
    .orderBy(desc(searchQueries.count), desc(searchQueries.lastSearchedAt))
    .limit(limit)
    .all();
  return rows.map((r) => r.query);
}
