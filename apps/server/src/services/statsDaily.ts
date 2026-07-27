import { and, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { videoStatsDaily } from '../db/schema.js';

// Präzise Tages-Statistik pro Video (Aufrufe + Wiedergabe-Sekunden). Die day-Keys
// sind Unix-ms zum UTC-Tagesbeginn — dieselbe Einheit wie DAY_MS in analytics.ts,
// damit fillVideoDays und das Frontend (new Date(day)) direkt passen.

export const STATS_DAY_MS = 86_400_000;

// Vorwärts-Delta pro Progress-Ping deckeln: normale Pings liefern ~10 s, ein
// zurückgelegter Sprung (Seek) darf die Wiedergabezeit nicht aufblähen.
const MAX_WATCH_DELTA = 60;

export function statsDayKey(now = Date.now()): number {
  return Math.floor(now / STATS_DAY_MS) * STATS_DAY_MS;
}

export interface VideoDayPoint {
  day: number; // Unix-ms zum UTC-Tagesbeginn
  views: number;
  watchSeconds: number;
}

// +1 Aufruf für den heutigen Tages-Bucket. Atomar (kein read-modify-write), damit
// gleichzeitige Aufrufe desselben Videos sich nicht überschreiben.
export async function recordDailyView(videoId: string): Promise<void> {
  const day = statsDayKey();
  await db
    .insert(videoStatsDaily)
    .values({ videoId, day, views: 1, watchSeconds: 0 })
    .onConflictDoUpdate({
      target: [videoStatsDaily.videoId, videoStatsDaily.day],
      set: { views: sql`${videoStatsDaily.views} + 1` },
    });
}

// += Wiedergabe-Sekunden (Vorwärts-Delta) für den heutigen Tages-Bucket.
export async function addDailyWatchSeconds(videoId: string, seconds: number): Promise<void> {
  const add = Math.min(Math.max(0, Math.floor(seconds)), MAX_WATCH_DELTA);
  if (add <= 0) return;
  const day = statsDayKey();
  await db
    .insert(videoStatsDaily)
    .values({ videoId, day, views: 0, watchSeconds: add })
    .onConflictDoUpdate({
      target: [videoStatsDaily.videoId, videoStatsDaily.day],
      set: { watchSeconds: sql`${videoStatsDaily.watchSeconds} + ${add}` },
    });
}

// Zusammenhängende Tagesreihe von sinceDay bis todayStart (beide UTC-Tagesbeginn);
// fehlende Tage werden mit Nullen aufgefüllt. sinceDay UND todayStart werden vom
// Aufrufer aus EINER Uhr-Lesung abgeleitet → immer exakt `days` Punkte, auch wenn
// die DB-Query eine UTC-Mitternacht überspannt.
function fillVideoDays(
  rows: Array<{ day: number; views: number; watchSeconds: number }>,
  sinceDay: number,
  todayStart: number,
): VideoDayPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: VideoDayPoint[] = [];
  for (let day = sinceDay; day <= todayStart; day += STATS_DAY_MS) {
    const r = byDay.get(day);
    out.push({ day, views: r?.views ?? 0, watchSeconds: r?.watchSeconds ?? 0 });
  }
  return out;
}

function mapRows(
  rows: Array<{ day: number; views: number; watchSeconds: number }>,
): Array<{ day: number; views: number; watchSeconds: number }> {
  return rows.map((r) => ({
    day: Number(r.day),
    views: Number(r.views),
    watchSeconds: Number(r.watchSeconds),
  }));
}

// ── Zeiträume & Bucket-Größen ────────────────────────────────────────────
// Für lange Zeiträume wären Tagespunkte unlesbar (365 Striche im Diagramm) —
// deshalb fasst der Server sie zu Wochen bzw. Monaten zusammen. Die Buckets
// werden in TS gebildet, nicht in SQL: strftime/date_trunc unterscheiden sich
// zwischen SQLite und PostgreSQL, und die Reihen sind klein.

export type StatsBucket = 'day' | 'week' | 'month';

export interface StatsRange {
  /** Anzahl Tage rückwärts inkl. heute; null = seit dem ersten Datenpunkt */
  days: number | null;
  bucket: StatsBucket;
}

// Wochenbeginn = Montag (UTC), damit Balken nicht mitten in der Woche starten
function weekStart(day: number): number {
  const d = new Date(day);
  const shift = (d.getUTCDay() + 6) % 7;
  return day - shift * STATS_DAY_MS;
}

function monthStart(day: number): number {
  const d = new Date(day);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function bucketStart(day: number, bucket: StatsBucket): number {
  if (bucket === 'week') return weekStart(day);
  if (bucket === 'month') return monthStart(day);
  return day;
}

function nextBucket(start: number, bucket: StatsBucket): number {
  if (bucket === 'day') return start + STATS_DAY_MS;
  if (bucket === 'week') return start + 7 * STATS_DAY_MS;
  const d = new Date(start);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

// Tageszeilen zu Buckets verdichten und die Lücken auffüllen (fehlende
// Zeiträume = 0), damit das Diagramm eine durchgehende Linie bekommt.
function fillBuckets(
  rows: Array<{ day: number; views: number; watchSeconds: number }>,
  fromDay: number,
  toDay: number,
  bucket: StatsBucket,
): VideoDayPoint[] {
  const sums = new Map<number, { views: number; watchSeconds: number }>();
  for (const r of rows) {
    const key = bucketStart(r.day, bucket);
    const acc = sums.get(key) ?? { views: 0, watchSeconds: 0 };
    acc.views += r.views;
    acc.watchSeconds += r.watchSeconds;
    sums.set(key, acc);
  }
  const out: VideoDayPoint[] = [];
  const last = bucketStart(toDay, bucket);
  // Deckel gegen absurde Reihen (z. B. „gesamt" mit einem Datensatz von 2019)
  for (let day = bucketStart(fromDay, bucket); day <= last && out.length < 400; ) {
    const acc = sums.get(day);
    out.push({ day, views: acc?.views ?? 0, watchSeconds: acc?.watchSeconds ?? 0 });
    day = nextBucket(day, bucket);
  }
  return out;
}

/** Zeitraum-Kennung → Tagesanzahl + passende Bucket-Größe. */
export function resolveStatsRange(key: string | undefined): StatsRange {
  switch (key) {
    case '7d':
      return { days: 7, bucket: 'day' };
    case '90d':
      return { days: 90, bucket: 'week' };
    case '12m':
      return { days: 365, bucket: 'month' };
    case 'all':
      return { days: null, bucket: 'month' };
    case '28d':
    default:
      return { days: 28, bucket: 'day' };
  }
}

// Frühester Tag mit Daten (für den Zeitraum „gesamt"); null = gar keine Daten.
async function firstDay(videoIds: string[] | null): Promise<number | null> {
  const row = await db
    .select({ day: sql<number | null>`min(${videoStatsDaily.day})` })
    .from(videoStatsDaily)
    .where(videoIds ? inArray(videoStatsDaily.videoId, videoIds) : undefined)
    .get();
  const day = row?.day == null ? null : Number(row.day);
  return day === null || Number.isNaN(day) ? null : day;
}

/**
 * Zeitreihe über eine Menge von Videos (null = alle, instanzweit) für einen
 * Zeitraum. Bei week/month liegen die Punkte auf dem Bucket-Beginn.
 */
export async function statsSeries(
  videoIds: string[] | null,
  range: StatsRange,
): Promise<VideoDayPoint[]> {
  const todayStart = statsDayKey();
  if (videoIds !== null && videoIds.length === 0) {
    return fillBuckets([], todayStart, todayStart, range.bucket);
  }
  const fromDay =
    range.days === null
      ? ((await firstDay(videoIds)) ?? todayStart)
      : todayStart - (range.days - 1) * STATS_DAY_MS;

  const conditions = [gte(videoStatsDaily.day, bucketStart(fromDay, range.bucket))];
  if (videoIds !== null) conditions.push(inArray(videoStatsDaily.videoId, videoIds));
  const rows = await db
    .select({
      day: videoStatsDaily.day,
      views: sql<number>`coalesce(sum(${videoStatsDaily.views}), 0)`,
      watchSeconds: sql<number>`coalesce(sum(${videoStatsDaily.watchSeconds}), 0)`,
    })
    .from(videoStatsDaily)
    .where(and(...conditions))
    .groupBy(videoStatsDaily.day)
    .all();
  return fillBuckets(mapRows(rows), fromDay, todayStart, range.bucket);
}

// Aggregierte Tagesreihe über eine Menge von Video-IDs (z. B. alle Videos eines
// Kanals oder ein einzelnes Video), letzte `days` Tage inkl. heute.
export async function dailyForVideos(videoIds: string[], days = 28): Promise<VideoDayPoint[]> {
  const todayStart = statsDayKey();
  const sinceDay = todayStart - (days - 1) * STATS_DAY_MS;
  if (videoIds.length === 0) return fillVideoDays([], sinceDay, todayStart);
  const rows = await db
    .select({
      day: videoStatsDaily.day,
      views: sql<number>`coalesce(sum(${videoStatsDaily.views}), 0)`,
      watchSeconds: sql<number>`coalesce(sum(${videoStatsDaily.watchSeconds}), 0)`,
    })
    .from(videoStatsDaily)
    .where(and(inArray(videoStatsDaily.videoId, videoIds), gte(videoStatsDaily.day, sinceDay)))
    .groupBy(videoStatsDaily.day)
    .all();
  return fillVideoDays(mapRows(rows), sinceDay, todayStart);
}

// Aggregierte Tagesreihe über ALLE Videos (instanzweit).
export async function dailyForAllVideos(days = 28): Promise<VideoDayPoint[]> {
  const todayStart = statsDayKey();
  const sinceDay = todayStart - (days - 1) * STATS_DAY_MS;
  const rows = await db
    .select({
      day: videoStatsDaily.day,
      views: sql<number>`coalesce(sum(${videoStatsDaily.views}), 0)`,
      watchSeconds: sql<number>`coalesce(sum(${videoStatsDaily.watchSeconds}), 0)`,
    })
    .from(videoStatsDaily)
    .where(gte(videoStatsDaily.day, sinceDay))
    .groupBy(videoStatsDaily.day)
    .all();
  return fillVideoDays(mapRows(rows), sinceDay, todayStart);
}
