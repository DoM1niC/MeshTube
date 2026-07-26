import { eq, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import {
  hiddenFeedMutationSchema,
  hiddenFeedPrefsSchema,
  type HiddenFeedMutation,
  type HiddenFeedPrefs,
  type HiddenFeedResolved,
  type VideoCategoryRef,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { tags, users, videoTags, videos } from '../db/schema.js';
import { categoryRefFor } from './categories.js';

export function parseHiddenFeedPrefs(raw: string | null | undefined): HiddenFeedPrefs {
  if (!raw) return { categories: [], tags: [] };
  try {
    return hiddenFeedPrefsSchema.parse(JSON.parse(raw));
  } catch {
    return { categories: [], tags: [] };
  }
}

/** Kategorie-IDs + Tag-Namen, die dieser Nutzer im Feed ausgeblendet hat. */
export async function hiddenFeedFiltersByUserId(
  userId: string,
): Promise<{ categoryIds: string[]; tagNames: string[] }> {
  const row = await db
    .select({ hiddenPrefs: users.hiddenPrefs })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  const prefs = parseHiddenFeedPrefs(row?.hiddenPrefs);
  return { categoryIds: prefs.categories, tagNames: prefs.tags };
}

/**
 * Feed-Bedingungen, die Videos mit ausgeblendeter Kategorie ODER einem
 * ausgeblendeten Tag herausfiltern. Videos ohne Kategorie bleiben (nur explizit
 * ausgeblendete Kategorien greifen). Leere Listen ⇒ keine Zusatzbedingung.
 */
export function userHiddenExclusion(categoryIds: string[], tagNames: string[]): SQL[] {
  const conds: SQL[] = [];
  if (categoryIds.length > 0) {
    conds.push(or(isNull(videos.categoryId), notInArray(videos.categoryId, categoryIds))!);
  }
  if (tagNames.length > 0) {
    conds.push(
      sql`not exists (select 1 from ${videoTags} inner join ${tags} on ${videoTags.tagId} = ${tags.id} where ${videoTags.videoId} = ${videos.id} and ${tags.name} in (${sql.join(
        tagNames.map((n) => sql`${n}`),
        sql`, `,
      )}))`,
    );
  }
  return conds;
}

/** Kategorie-IDs → Referenzen (Name fürs UI) auflösen; unbekannte fliegen raus. */
export async function resolveHiddenFeed(prefs: HiddenFeedPrefs): Promise<HiddenFeedResolved> {
  const refs = await Promise.all(prefs.categories.map((id) => categoryRefFor(id)));
  return {
    categories: refs.filter((c): c is VideoCategoryRef => c !== null),
    tags: prefs.tags,
  };
}

async function loadPrefs(userId: string): Promise<HiddenFeedPrefs> {
  const row = await db
    .select({ hiddenPrefs: users.hiddenPrefs })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  return parseHiddenFeedPrefs(row?.hiddenPrefs);
}

async function savePrefs(userId: string, prefs: HiddenFeedPrefs): Promise<void> {
  const isEmpty = prefs.categories.length === 0 && prefs.tags.length === 0;
  await db
    .update(users)
    .set({ hiddenPrefs: isEmpty ? null : JSON.stringify(prefs) })
    .where(eq(users.id, userId));
}

/** Eine Kategorie/einen Tag aus-/wieder einblenden; liefert die aufgelöste Liste. */
export async function mutateHiddenFeed(
  userId: string,
  raw: unknown,
  action: 'add' | 'remove',
): Promise<HiddenFeedResolved> {
  const mutation: HiddenFeedMutation = hiddenFeedMutationSchema.parse(raw);
  // Tags werden normalisiert gespeichert (lowercase, ohne #) — passend zu video_tags.
  const value =
    mutation.kind === 'tag'
      ? mutation.value.trim().toLowerCase().replace(/^#/, '')
      : mutation.value;
  const prefs = await loadPrefs(userId);
  const list = mutation.kind === 'category' ? prefs.categories : prefs.tags;
  const next =
    action === 'add'
      ? list.includes(value)
        ? list
        : [...list, value]
      : list.filter((v) => v !== value);
  const updated: HiddenFeedPrefs =
    mutation.kind === 'category' ? { ...prefs, categories: next } : { ...prefs, tags: next };
  await savePrefs(userId, updated);

  // „Nicht mehr zeigen" ist auch eine Geschmacksaussage: das Interessenprofil
  // bekommt einen deutlichen Malus, damit VERWANDTE Inhalte ebenfalls nach
  // hinten rutschen — nicht nur die harte Ausblendung greift. Beim Wieder-
  // Einblenden wird der Malus zurückgenommen.
  const { applyRefInterest, HIDDEN_WEIGHT } = await import('./interests.js');
  const delta = action === 'add' ? HIDDEN_WEIGHT : -HIDDEN_WEIGHT;
  if (mutation.kind === 'category') {
    await applyRefInterest(userId, 'category', value, delta).catch(() => {});
  } else {
    // hiddenPrefs speichert Tag-NAMEN, das Profil arbeitet mit Tag-IDs.
    const tag = await db.select({ id: tags.id }).from(tags).where(eq(tags.name, value)).get();
    if (tag) await applyRefInterest(userId, 'tag', tag.id, delta).catch(() => {});
  }
  return resolveHiddenFeed(updated);
}

export async function getHiddenFeed(userId: string): Promise<HiddenFeedResolved> {
  return resolveHiddenFeed(await loadPrefs(userId));
}
