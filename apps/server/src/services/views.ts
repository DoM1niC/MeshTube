import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { db } from '../db/index.js';
import { videos } from '../db/schema.js';
import { sha256hex } from '../lib/crypto.js';
import { rkey } from '../lib/redisKeys.js';
import { recordDailyView } from './statsDaily.js';

const DEDUP_TTL_SECONDS = 6 * 60 * 60; // ein View pro Zuschauer alle 6 h

// In-Memory-Fallback, falls Valkey nicht erreichbar ist (und für Tests)
const memoryDedup = new Map<string, number>();

export async function isFirstView(redis: Redis | null, key: string): Promise<boolean> {
  if (redis) {
    try {
      const result = await redis.set(key, '1', 'EX', DEDUP_TTL_SECONDS, 'NX');
      return result === 'OK';
    } catch {
      // Valkey down → Fallback unten
    }
  }
  const now = Date.now();
  // gelegentlich aufräumen
  if (memoryDedup.size > 10_000) {
    for (const [k, expires] of memoryDedup) {
      if (expires < now) memoryDedup.delete(k);
    }
  }
  const expires = memoryDedup.get(key);
  if (expires !== undefined && expires > now) return false;
  memoryDedup.set(key, now + DEDUP_TTL_SECONDS * 1000);
  return true;
}

// Zählt einen Aufruf — dedupliziert pro Zuschauer (Session bzw. IP+UA).
export async function registerView(
  redis: Redis | null,
  videoId: string,
  viewerKey: string,
): Promise<void> {
  const key = rkey(`view:${videoId}:${sha256hex(viewerKey).slice(0, 32)}`);
  if (!(await isFirstView(redis, key))) return;
  await db
    .update(videos)
    .set({ views: sql`${videos.views} + 1` })
    .where(eq(videos.id, videoId));
  // Präzise Tages-Statistik: an derselben (deduplizierten) Stelle mitzählen,
  // damit die Tagesreihe mit videos.views abgleichbar bleibt.
  await recordDailyView(videoId);
}
