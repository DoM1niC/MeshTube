import type { SensitiveType } from '@meshtube/shared';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, searchQueries, tags, videoSearchRows, videoTags, videos } from '../db/schema.js';
import { filterEq } from '../lib/sqlFilter.js';
import { blockedChannelExclusion } from './blocks.js';
import { channelViewableSql, type Viewer } from './channelAccess.js';
import { toPublicChannel } from './channels.js';
import type { DbUser } from './users.js';

// Pflegt den FTS5-Index (videos_fts). Bewusst hinter diesem Interface gekapselt,
// damit Phase 9 auf PostgreSQL-tsvector wechseln kann, ohne Aufrufer anzufassen.

/**
 * Die FTS5-Tabelle aus Migration 0007 — nur als Abfrage-Handle, nicht im Schema
 * (drizzle-kit legt keine virtuellen Tabellen an). `rank` ist die versteckte
 * Relevanz-Spalte (bm25, kleiner = besser).
 */
const videosFts = sqliteTable('videos_fts', {
  rowid: integer('rowid').notNull(),
  videoId: text('video_id').notNull(),
  rank: real('rank').notNull(),
});

/** Videos je Durchgang (eine Transaktion) beim Indexieren und Aufräumen. */
const INDEX_BATCH = 200;

export async function reindexVideo(videoId: string): Promise<void> {
  await indexVideos([videoId]);
}

/**
 * Videos (neu) in den Index schreiben: alte Zeile über ihre rowid entfernen,
 * neue anlegen, Zuordnung merken — in EINER Transaktion, sonst ließen zwei
 * gleichzeitige Aufrufe für dasselbe Video eine Dublette zurück. Videos, die es
 * nicht mehr gibt, fallen dabei aus dem Index. Nicht innerhalb einer anderen
 * Transaktion aufrufen.
 */
async function indexVideos(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      description: videos.description,
      channelName: channels.name,
    })
    .from(videos)
    .leftJoin(channels, eq(channels.id, videos.channelId))
    .where(inArray(videos.id, ids))
    .all();
  const tagsOf = new Map<string, string[]>();
  if (rows.length > 0) {
    const tagRows = await db
      .select({ videoId: videoTags.videoId, name: tags.name })
      .from(videoTags)
      .innerJoin(tags, eq(tags.id, videoTags.tagId))
      .where(
        inArray(
          videoTags.videoId,
          rows.map((r) => r.id),
        ),
      )
      .all();
    for (const { videoId, name } of tagRows) {
      tagsOf.set(videoId, [...(tagsOf.get(videoId) ?? []), name]);
    }
  }
  await db.transaction(async (tx) => {
    const previous = await tx
      .select()
      .from(videoSearchRows)
      .where(inArray(videoSearchRows.videoId, ids))
      .all();
    if (previous.length > 0) {
      await tx.run(
        sql`DELETE FROM videos_fts WHERE rowid IN (${sql.join(
          previous.map((p) => sql`${p.ftsRowid}`),
          sql`, `,
        )})`,
      );
      await tx.delete(videoSearchRows).where(inArray(videoSearchRows.videoId, ids));
    }
    for (const video of rows) {
      const inserted = await tx.run(
        sql`INSERT INTO videos_fts (video_id, title, description, tags, channel_name)
            VALUES (${video.id}, ${video.title}, ${video.description},
                    ${(tagsOf.get(video.id) ?? []).join(' ')}, ${video.channelName ?? ''})`,
      );
      await tx
        .insert(videoSearchRows)
        .values({ videoId: video.id, ftsRowid: Number(inserted.lastInsertRowid) });
    }
  });
}

export async function removeFromIndex(videoId: string): Promise<void> {
  await removeIndexRows(
    await db.select().from(videoSearchRows).where(eq(videoSearchRows.videoId, videoId)).all(),
  );
}

async function removeIndexRows(rows: { videoId: string; ftsRowid: number }[]): Promise<void> {
  for (let i = 0; i < rows.length; i += INDEX_BATCH) {
    const part = rows.slice(i, i + INDEX_BATCH);
    await db.transaction(async (tx) => {
      await tx.run(
        sql`DELETE FROM videos_fts WHERE rowid IN (${sql.join(
          part.map((p) => sql`${p.ftsRowid}`),
          sql`, `,
        )})`,
      );
      await tx.delete(videoSearchRows).where(
        inArray(
          videoSearchRows.videoId,
          part.map((p) => p.videoId),
        ),
      );
    });
  }
}

/**
 * Index-Einträge gelöschter Videos entfernen: Kaskaden (Kanal, Konto,
 * Entwurfs-Aufräumen) löschen Videos, ohne removeFromIndex zu rufen — deshalb
 * läuft das auch stündlich mit (services/retention.ts). Die Treffer solcher
 * Einträge fielen zwar in der Suche heraus, belegten aber Plätze im Fenster.
 * `unmapped` entfernt zusätzlich Index-Zeilen ohne Zuordnung (Altbestand von
 * vor der Zuordnung, Dubletten) — ein Durchlauf über den ganzen Index, deshalb
 * nur beim Start.
 */
export async function pruneSearchIndex(opts: { unmapped?: boolean } = {}): Promise<number> {
  const gone = await db
    .select()
    .from(videoSearchRows)
    .where(sql`${videoSearchRows.videoId} NOT IN (SELECT ${videos.id} FROM ${videos})`)
    .all();
  await removeIndexRows(gone);
  if (opts.unmapped) {
    await db.run(
      sql`DELETE FROM videos_fts WHERE rowid NOT IN (SELECT fts_rowid FROM video_search_rows)`,
    );
  }
  return gone.length;
}

/**
 * Beim Serverstart (vor dem ersten Request): aufräumen und fehlende Videos
 * nachtragen — beides über Indizes. Vorher prüfte ein LEFT JOIN auf die nicht
 * indizierte video_id jeden Index-Eintrag je Video: quadratisch, 20 000 Videos
 * brauchten 83 s.
 */
export async function backfillSearchIndex(): Promise<number> {
  await pruneSearchIndex({ unmapped: true });
  const missing = await db
    .select({ id: videos.id })
    .from(videos)
    .where(sql`${videos.id} NOT IN (SELECT ${videoSearchRows.videoId} FROM ${videoSearchRows})`)
    .all();
  for (let i = 0; i < missing.length; i += INDEX_BATCH) {
    await indexVideos(missing.slice(i, i + INDEX_BATCH).map((row) => row.id));
  }
  return missing.length;
}

export async function reindexChannelVideos(channelId: string): Promise<void> {
  const rows = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.channelId, channelId))
    .all();
  for (let i = 0; i < rows.length; i += INDEX_BATCH) {
    await indexVideos(rows.slice(i, i + INDEX_BATCH).map((row) => row.id));
  }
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

// Ohne Dauer (NULL) fällt ein Video aus jeder Klasse — Vergleiche mit NULL sind nie wahr
function durationCondition(filter: SearchDurationFilter): SQL {
  if (filter === 'kurz') return lt(videos.durationSeconds, 4 * 60);
  if (filter === 'mittel') {
    return and(gte(videos.durationSeconds, 4 * 60), lte(videos.durationSeconds, 20 * 60))!;
  }
  return gt(videos.durationSeconds, 20 * 60);
}

/**
 * So viele Treffer bewertet die Suche höchstens. Für ORDER BY rank rechnet
 * FTS5 die Relevanz (bm25) JEDES Treffers aus — ein Allerweltswort kostete bei
 * 100 000 Videos allein dafür 81 ms, in denen libsql den Server anhält. Die
 * Treffer kommen stattdessen in rowid-Folge (zuletzt indiziert zuerst), nach
 * dem Fenster ist Schluss; nur diese werden bewertet, gefiltert und sortiert.
 * Kleinere Treffermengen liegen ganz im Fenster — für sie ändert sich nichts.
 */
export const SEARCH_WINDOW = 2000;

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
  const match = buildMatchQuery(query);
  if (!match) return [];

  // Kategorie-Slug einmalig auflösen
  let categoryId: string | null = null;
  if (opts.category) {
    const { findCategoryBySlug } = await import('./categories.js');
    const cat = await findCategoryBySlug(opts.category);
    if (!cat) return [];
    categoryId = cat.id;
  }

  const { sensitiveExclusion, toPublicVideos } = await import('./videos.js');
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  const hits = db
    .select({ videoId: videosFts.videoId, rank: videosFts.rank })
    .from(videosFts)
    .where(sql`${videosFts} MATCH ${match}`)
    .orderBy(desc(videosFts.rowid))
    .limit(SEARCH_WINDOW)
    .as('hits');

  // Filter und Sortierung in EINER Abfrage — vorher kamen die besten 100 Treffer
  // aus dem Index und wurden dann einzeln geladen und geprüft (bis zu 207
  // Anweisungen), und die Filter griffen erst nach dem Schnitt: Wer nur Shorts
  // suchte, fand keine, wenn unter den besten 100 keiner war. Einstieg sind die
  // Treffer, die Video-Bedingungen deshalb nur als Filter (lib/sqlFilter.ts).
  const conditions: SQL[] = [
    filterEq(videos.visibility, 'public'),
    filterEq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts.viewer ?? null),
    ...sensitiveExclusion(opts.hidden ?? []),
    ...blockedChannelExclusion(opts.blockedIds ?? []),
  ];
  if (opts.type) conditions.push(filterEq(videos.isShort, opts.type === 'short'));
  if (opts.date) conditions.push(gte(sortKey, now - DATE_FILTER_MS[opts.date]));
  if (opts.duration) conditions.push(durationCondition(opts.duration));
  if (categoryId) conditions.push(filterEq(videos.categoryId, categoryId));

  const sort = opts.sort ?? 'relevance';
  const order =
    sort === 'newest'
      ? [desc(sortKey), desc(videos.id)]
      : sort === 'popular'
        ? [desc(videos.views), desc(sortKey)]
        : [asc(hits.rank), desc(sortKey)];
  const rows = await db
    .select({ video: videos, channel: channels })
    .from(hits)
    .innerJoin(videos, eq(videos.id, hits.videoId))
    .innerJoin(channels, eq(channels.id, videos.channelId))
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit)
    .all();
  return toPublicVideos(rows);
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
