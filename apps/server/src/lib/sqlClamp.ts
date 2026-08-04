import { sql, type SQL } from 'drizzle-orm';

/**
 * Begrenzt einen Ausdruck auf [-limit, +limit] — ohne ihn mehrfach einzusetzen.
 *
 * Die naheliegende Schreibweise
 *   `case when X > c then c when X < -c then -c else X end`
 * nennt X DREIMAL. Steht in X eine korrelierte Unterabfrage, wertet SQLite sie
 * auch dreimal je Zeile aus. Im Feed-Ranking potenzierte sich das über
 * geschachtelte Deckel (Kanal-Term im Interessen-Score, dieser wiederum im
 * Gesamtdeckel, das Ergebnis nochmals im Rang-Fenster): EINE Ranking-Query kam
 * so auf 45 Lookups in `user_interests` statt auf eine Handvoll.
 *
 * min/max mit zwei Argumenten nennen X dagegen genau einmal. Das ist die zweite
 * Dialekt-Stelle des Feed-Rankings neben `sqlRandom()`: SQLite kennt die
 * skalaren `min(a,b)`/`max(a,b)`, PostgreSQL (Phase 9) schreibt dafür
 * `least(a,b)`/`greatest(a,b)` — dort ist `min`/`max` ausschließlich eine
 * Aggregatfunktion. Beim Umstieg ist also genau diese Datei anzupassen.
 */
export function sqlClamp(expr: SQL, limit: number): SQL<number> {
  return sql<number>`min(max(${expr}, ${-limit}), ${limit})`;
}
