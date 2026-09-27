// Gedächtnis des Shorts-Feeds für GÄSTE.
//
// Angemeldete Nutzer haben ein serverseitiges Auslieferungs-Gedächtnis
// (feed_impressions). Ausgeloggte haben keins — für sie war der Feed strikt
// chronologisch und lieferte bei jedem Einstieg exakt dieselben Shorts in
// derselben Reihenfolge. Also führt der Client die Liste selbst und schickt
// sie als `exclude=` mit; der Server mischt den Rest zufällig.
//
// Bewusst schlicht: localStorage, keine Server-Runde, kein Cookie.

const KEY = 'mt_shorts_seen';
/** Nach dieser Zeit darf ein Short wieder auftauchen. */
const TTL_MS = 6 * 60 * 60_000;
/** Deckel, damit die Query-URL nicht ausufert (Server nimmt max. 300). */
const MAX = 250;

type Entry = { id: string; at: number };

function read(): Entry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - TTL_MS;
    return (parsed as Entry[]).filter((e) => e && typeof e.id === 'string' && e.at > cutoff);
  } catch {
    return [];
  }
}

function write(entries: Entry[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(KEY, JSON.stringify(entries.slice(-MAX)));
  } catch {
    /* Speicher voll / privater Modus — dann eben ohne Gedächtnis */
  }
}

/** Zuletzt gesehene IDs, neueste zuletzt. */
export function seenShortIds(): string[] {
  return read().map((e) => e.id);
}

/** Ausgelieferte Shorts vormerken (der Server sieht sie nicht). */
export function rememberShorts(ids: string[]): void {
  if (ids.length === 0) return;
  const existing = read();
  const known = new Set(existing.map((e) => e.id));
  const now = Date.now();
  const merged = [
    ...existing,
    ...ids.filter((id) => !known.has(id)).map((id) => ({ id, at: now })),
  ];
  write(merged);
}

/** Als Query-Parameter (leer, wenn nichts zu merken ist). */
export function seenShortsParam(): string {
  return seenShortIds().join(',');
}
