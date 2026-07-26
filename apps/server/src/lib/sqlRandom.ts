import { sql, type SQL } from 'drizzle-orm';

/**
 * Zufällige Sortierung als SQL-Ausdruck — die EINZIGE Dialekt-Stelle im
 * Feed-Ranking. SQLite kennt `random()` (64-Bit-Integer), PostgreSQL (Phase 9)
 * liefert mit `random()` eine Fließkommazahl 0..1; für ein reines ORDER BY ist
 * beides gleichwertig, deshalb steht hier bewusst nur der nackte Aufruf.
 *
 * Wichtig: Zufall darf im Feed NIE über die Reihenfolge entscheiden, solange
 * Relevanz unterscheidbar ist. Er kommt deshalb erst NACH dem Rang-Fenster und
 * der Rotation zum Zug (siehe rankedFeed in services/videos.ts).
 */
export function sqlRandom(): SQL {
  return sql`random()`;
}
