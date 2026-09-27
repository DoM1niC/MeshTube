// Kandidaten fürs Feed-Ranking — eine begrenzte Menge statt des ganzen Katalogs.
//
// rankedFeed rechnete den Rang (je ~20 Unterabfragen: Interessen, Impressionen,
// Verlauf, Reaktionen) für JEDES öffentliche Video der Art und schnitt erst
// danach ab: bei 100 000 Videos ~1 s je „Für dich", und libsql hält dabei den
// ganzen Server an. Das Zeitfenster aus Pass 1 half nicht — importierte Videos
// gelten ab Abschluss des Imports als veröffentlicht, also als frisch.
//
// Jetzt kommen die Kandidaten aus wenigen Index-Abfragen; gerankt wird nur über
// sie, die Dauer hängt nicht mehr an der Kataloggröße. Kleine Instanzen haben
// weiterhin den ganzen Katalog im Ranking (alle Quellen zusammen decken ihn ab).
import { and, asc, desc, eq, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { videos } from '../db/schema.js';
import { filterEq } from '../lib/sqlFilter.js';
import { topInterests } from './interests.js';

export const CANDIDATE_LIMITS = {
  /** Frische: die neuesten */
  recent: 800,
  /** Beliebtheit: die meistgesehenen — sie tragen den Kaltstart */
  popular: 200,
  /** Profil: die stärksten Kanäle, je die neuesten */
  channels: 20,
  perChannel: 30,
  /** Profil: die stärksten Kategorien, je die neuesten */
  categories: 3,
  perCategory: 100,
  /**
   * Entdeckung: zufällige Zeitpunkte im ganzen Katalog, je ein kleines Fenster.
   * Ohne sie käme älterer Bestand außerhalb von Frische, Beliebtheit und Profil
   * nie wieder in einen Feed.
   */
  discovery: 4,
  perDiscovery: 40,
} as const;

type Kind = 'video' | 'short';

/** Sortierschlüssel der Feeds — genau der Ausdruck von videos_feed_sort_idx. */
const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;

/**
 * Nur die billigen Bedingungen — alles Weitere (Sperren, Sichtbarkeit des
 * Kanals, sensible Inhalte, Ausgeblendetes) prüft danach das Ranking selbst.
 *
 * Einstieg: ohne Kategorie der Sortier-Index, mit Kategorie deren Index
 * (category_id, published_at) und die breiten Bedingungen nur als Filter —
 * sonst lief eine seltene Kategorie den ganzen Sortier-Index ab, bis sie ihre
 * 800 Treffer beisammen hatte („Für dich" mit seltener Kategorie, 100 000
 * Videos: 50 → 17 ms). `order` ist die Reihenfolge des jeweiligen Index;
 * öffentliche fertige Videos haben publishedAt ohnehin (gesetzt beim Abschluss
 * der Verarbeitung).
 */
function entryConditions(kind: Kind, now: number, category: string | null) {
  const is = category ? filterEq : eq;
  return {
    where: [
      is(videos.visibility, 'public'),
      is(videos.status, 'ready'),
      is(videos.isShort, kind === 'short'),
      ...(category ? [eq(videos.categoryId, category)] : []),
    ],
    published: or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    order: category ? sql<number>`${videos.publishedAt}` : sortKey,
  };
}

const POPULAR_TTL_MS = 5 * 60_000;
const popularCache = new Map<string, { ids: string[]; at: number }>();

/**
 * Die Meistgesehenen einer Art — Kandidaten fürs Ranking und „Empfehlungen"
 * unter einem Video für Gäste. Sie sind für alle gleich und ändern sich
 * langsam: Ein eigener Index dafür (visibility, status, is_short, views) lockte
 * den Planer ohne Statistik auf Kanal- und Tag-Seite in einen Durchlauf über
 * den ganzen Katalog (4 → 124 ms). Stattdessen sortiert EINE Abfrage alle paar
 * Minuten.
 */
export async function popularVideoIds(
  kind: Kind,
  now: number,
  category: string | null = null,
): Promise<string[]> {
  const key = `${kind}:${category ?? ''}`;
  const cached = popularCache.get(key);
  if (cached && now - cached.at < POPULAR_TTL_MS) return cached.ids;
  const { where, published } = entryConditions(kind, now, category);
  const rows = await db
    .select({ id: videos.id })
    .from(videos)
    .where(and(...where, published))
    .orderBy(desc(videos.views))
    .limit(CANDIDATE_LIMITS.popular)
    .all();
  const ids = rows.map((row) => row.id);
  popularCache.set(key, { ids, at: now });
  return ids;
}

export async function feedCandidateIds(opts: {
  kind: Kind;
  now: number;
  /** angemeldet: zusätzlich Kandidaten aus dem Interessenprofil */
  userId?: string | null;
  categoryId?: string | null;
}): Promise<string[]> {
  const limits = CANDIDATE_LIMITS;
  const category = opts.categoryId ?? null;
  const { where, published, order } = entryConditions(opts.kind, opts.now, category);
  const ids = new Set<string>();
  const take = async (conditions: SQL[], orderBy: SQL, count: number) => {
    const rows = await db
      .select({ id: videos.id })
      .from(videos)
      .where(and(...conditions))
      .orderBy(orderBy)
      .limit(count)
      .all();
    for (const row of rows) ids.add(row.id);
  };

  await take([...where, published], desc(order), limits.recent);
  for (const id of await popularVideoIds(opts.kind, opts.now, category)) ids.add(id);

  if (opts.userId) {
    // Einstieg über Kanal bzw. Kategorie — Sichtbarkeit und Status nur als Filter
    const narrow = [
      filterEq(videos.visibility, 'public'),
      filterEq(videos.status, 'ready'),
      ...(category ? [filterEq(videos.categoryId, category)] : []),
      published,
    ];
    const [channelsOfInterest, categoriesOfInterest] = await Promise.all([
      topInterests(opts.userId, 'channel', limits.channels),
      category ? Promise.resolve([]) : topInterests(opts.userId, 'category', limits.categories),
    ]);
    // Je Kanal eine eigene kleine Abfrage (videos_channel_kind_idx — Kanal und
    // Art, dann die neuesten): Kanal-Vielfalt muss schon in der KANDIDATENMENGE
    // stecken, sonst belegte der fleißigste Lieblingskanal alle Plätze.
    for (const { refId } of channelsOfInterest) {
      await take(
        [...narrow, eq(videos.channelId, refId), eq(videos.isShort, opts.kind === 'short')],
        desc(videos.publishedAt),
        limits.perChannel,
      );
    }
    for (const { refId } of categoriesOfInterest) {
      await take(
        [...narrow, eq(videos.categoryId, refId), filterEq(videos.isShort, opts.kind === 'short')],
        desc(videos.publishedAt),
        limits.perCategory,
      );
    }
  }

  // Entdeckung: vom ältesten Video bis jetzt zufällige Zeitpunkte, je die
  // Videos direkt davor (Bereichssuche im Index, kein Durchlauf)
  const oldest = await db
    .select({ at: order })
    .from(videos)
    // NULL stünde aufsteigend vorn (nur beim Einstieg über die Kategorie möglich)
    .where(and(...where, isNotNull(order)))
    .orderBy(asc(order))
    .limit(1)
    .get();
  if (oldest?.at != null && Number(oldest.at) < opts.now) {
    const from = Number(oldest.at);
    for (let i = 0; i < limits.discovery; i++) {
      const at = Math.round(from + Math.random() * (opts.now - from));
      await take([...where, published, lte(order, at)], desc(order), limits.perDiscovery);
    }
  }
  return [...ids];
}
