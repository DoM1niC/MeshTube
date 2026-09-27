import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type {
  CreateCategoryRequest,
  UpdateCategoryRequest,
  VideoCategory,
  VideoCategoryRef,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, videoCategories, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';

export type DbCategory = typeof videoCategories.$inferSelect;

// Slug aus dem Namen ableiten (Umlaute transliterieren, Sonderzeichen entfernen).
export function slugifyCategory(name: string): string {
  const slug = name
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' und ')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return slug || `kat-${uuidv7().slice(-6)}`;
}

// In-Memory-Cache (Kategorien sind wenige, ändern sich selten) — vermeidet
// N+1-Lookups beim Aufbau von Feeds/Video-Antworten.
let cache: DbCategory[] | null = null;
let mapCache: Map<string, DbCategory> | null = null;

async function loadCache(): Promise<DbCategory[]> {
  if (cache) return cache;
  cache = await db
    .select()
    .from(videoCategories)
    .orderBy(asc(videoCategories.position), asc(videoCategories.name))
    .all();
  mapCache = new Map(cache.map((c) => [c.id, c]));
  return cache;
}

function invalidateCache(): void {
  cache = null;
  mapCache = null;
}

export function toCategoryRef(category: DbCategory): VideoCategoryRef {
  return { id: category.id, slug: category.slug, name: category.name };
}

/** Kategorie-Referenz für ein Video (aus Cache; null wenn keine/unbekannt). */
export async function categoryRefFor(categoryId: string | null): Promise<VideoCategoryRef | null> {
  if (!categoryId) return null;
  await loadCache();
  const cat = mapCache!.get(categoryId);
  return cat ? toCategoryRef(cat) : null;
}

/** Öffentliche Liste (sortiert) für Dropdowns und Filter. */
export async function listCategories(): Promise<VideoCategory[]> {
  const rows = await loadCache();
  return rows.map((c) => ({ id: c.id, slug: c.slug, name: c.name, position: c.position }));
}

export async function findCategoryBySlug(slug: string): Promise<DbCategory | undefined> {
  const rows = await loadCache();
  return rows.find((c) => c.slug === slug.toLowerCase());
}

/**
 * Öffentliche Liste, sortiert nach Popularität (meiste SICHTBARE Videos/Stories
 * zuerst) — für die gerankten Filter-Chips auf der Startseite. Zählt nur
 * public + ready + bereits veröffentlichte Inhalte.
 */
export async function listCategoriesRanked(): Promise<VideoCategory[]> {
  const rows = await loadCache();
  const now = Date.now();
  const counts = await db
    .select({ categoryId: videos.categoryId, count: sql<number>`count(*)` })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(
      and(
        eq(videos.visibility, 'public'),
        eq(videos.status, 'ready'),
        or(isNull(videos.publishedAt), lte(videos.publishedAt, now)),
        // Globales Ranking → nur öffentlich sichtbare Kanäle zählen
        isNull(channels.bannedAt),
        eq(channels.audience, 'public'),
      ),
    )
    .groupBy(videos.categoryId)
    .all();
  const byId = new Map(counts.map((r) => [r.categoryId, r.count]));
  return rows
    .map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      position: c.position,
      videoCount: byId.get(c.id) ?? 0,
    }))
    .sort((a, b) => (b.videoCount ?? 0) - (a.videoCount ?? 0) || a.position - b.position);
}

/** Admin-Liste inkl. Video-Anzahl je Kategorie. */
export async function listCategoriesWithCounts(): Promise<VideoCategory[]> {
  const rows = await loadCache();
  const counts = await db
    .select({ categoryId: videos.categoryId, count: sql<number>`count(*)` })
    .from(videos)
    .groupBy(videos.categoryId)
    .all();
  const byId = new Map(counts.map((r) => [r.categoryId, r.count]));
  return rows.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    position: c.position,
    videoCount: byId.get(c.id) ?? 0,
  }));
}

export async function createCategory(input: CreateCategoryRequest): Promise<DbCategory> {
  const slug = input.slug ?? slugifyCategory(input.name);
  const existing = await db
    .select({ id: videoCategories.id })
    .from(videoCategories)
    .where(eq(videoCategories.slug, slug))
    .get();
  if (existing) throw new ApiError(409, 'SLUG_TAKEN', 'Diese Kategorie (Slug) existiert bereits.');

  const maxPos = await db
    .select({ max: sql<number>`coalesce(max(${videoCategories.position}), -1)` })
    .from(videoCategories)
    .get();
  const category: typeof videoCategories.$inferInsert = {
    id: uuidv7(),
    slug,
    name: input.name,
    position: (maxPos?.max ?? -1) + 1,
    createdAt: Date.now(),
  };
  await db.insert(videoCategories).values(category);
  invalidateCache();
  return (await db
    .select()
    .from(videoCategories)
    .where(eq(videoCategories.id, category.id))
    .get())!;
}

export async function updateCategory(
  id: string,
  patch: UpdateCategoryRequest,
): Promise<DbCategory> {
  const current = await db.select().from(videoCategories).where(eq(videoCategories.id, id)).get();
  if (!current) throw new ApiError(404, 'NOT_FOUND', 'Kategorie nicht gefunden.');
  if (Object.keys(patch).length > 0) {
    await db.update(videoCategories).set(patch).where(eq(videoCategories.id, id));
    invalidateCache();
  }
  return (await db.select().from(videoCategories).where(eq(videoCategories.id, id)).get())!;
}

export async function deleteCategory(id: string): Promise<void> {
  const current = await db
    .select({ id: videoCategories.id })
    .from(videoCategories)
    .where(eq(videoCategories.id, id))
    .get();
  if (!current) throw new ApiError(404, 'NOT_FOUND', 'Kategorie nicht gefunden.');
  // Videos verlieren nur die Zuordnung (FK onDelete: set null)
  await db.delete(videoCategories).where(eq(videoCategories.id, id));
  invalidateCache();
}

/** Prüft, ob eine categoryId existiert (für Video-Update-Validierung). */
export async function categoryExists(categoryId: string): Promise<boolean> {
  await loadCache();
  return mapCache!.has(categoryId);
}
