import { sql } from 'drizzle-orm';
import type { PublicVideo } from '@meshtube/shared';
import { db } from '../db/index.js';
import { findChannelById } from './channels.js';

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

export async function searchVideos(
  query: string,
  opts: { type?: 'video' | 'short'; limit?: number } = {},
): Promise<PublicVideo[]> {
  const match = buildMatchQuery(query);
  if (!match) return [];

  const hits = await db.all<{ video_id: string }>(
    sql`SELECT video_id FROM videos_fts WHERE videos_fts MATCH ${match} LIMIT 100`,
  );
  if (hits.length === 0) return [];

  const { findVideoById, toPublicVideo } = await import('./videos.js');
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const results: PublicVideo[] = [];

  // FTS-Relevanz-Reihenfolge beibehalten, Sichtbarkeit serverseitig erzwingen
  for (const hit of hits) {
    if (results.length >= limit) break;
    const video = await findVideoById(hit.video_id);
    if (!video) continue;
    if (video.visibility !== 'public' || video.status !== 'ready') continue;
    if (video.publishedAt !== null && video.publishedAt > now) continue;
    if (opts.type === 'short' && !video.isShort) continue;
    if (opts.type === 'video' && video.isShort) continue;
    results.push(await toPublicVideo(video));
  }
  return results;
}
