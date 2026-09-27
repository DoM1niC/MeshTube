// Gleichheit als reiner FILTER, nicht als Einstieg in einen Index.
//
// SQLite hat hier keine Planer-Statistik (kein ANALYZE) und schätzt: Ein Index
// mit mehr Gleichheitsspalten ist selektiver. `visibility = 'public' AND status =
// 'ready' AND is_short = ?` passt auf die breiten Feed-Indizes — und trifft fast
// den ganzen Katalog. So las die Tag-Seite alle öffentlichen Videos statt der
// paar mit dem Tag, und das Ranking alle statt seiner Kandidatenliste.
//
// Mit Statistik (ANALYZE) kippten dafür andere Seiten (Startseite 4 → 137 ms,
// gemessen bei 100 000 Videos): Die Pläne sollen deshalb unabhängig davon stimmen.
// `coalesce(x, x)` ist immer `x` — gleiche Bedeutung, auch in PostgreSQL, aber
// kein Bezug mehr zu einem Index. Nur verwenden, wo ein anderer Einstieg
// (Kandidatenliste, Tag, Kanal) den Weg vorgibt.
import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

export function filterEq(column: AnyColumn, value: unknown): SQL {
  return sql`coalesce(${column}, ${column}) = ${sql.param(value, column)}`;
}

/** Wie filterEq, für eine Werteliste (leer ⇒ nichts passt, wie inArray). */
export function filterIn(column: AnyColumn, values: unknown[]): SQL {
  if (values.length === 0) return sql`false`;
  const params = values.map((value) => sql.param(value, column));
  return sql`coalesce(${column}, ${column}) in (${sql.join(params, sql`, `)})`;
}
