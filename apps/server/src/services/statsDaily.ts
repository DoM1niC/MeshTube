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
