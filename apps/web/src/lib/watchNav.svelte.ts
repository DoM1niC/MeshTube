// Session-Verlauf der besuchten Videos (lokal UND föderiert) → Vor/Zurück im
// Player, seitenübergreifend (/watch/[id] und /remote/[id]). Ein einfacher
// Cursor über die Besuchsreihenfolge; folgt sowohl den Player-Buttons als auch
// Browser-Vor/Zurück (gleiche Nachbar-ID → Cursor bewegen, sonst neuer Sprung,
// der den „Vorwärts"-Zweig verwirft — wie im Browser).

export type WatchKind = 'local' | 'remote';
export interface WatchEntry {
  id: string;
  kind: WatchKind;
}

let entries = $state<WatchEntry[]>([]);
let cursor = $state(-1);

function same(a: WatchEntry | null | undefined, id: string, kind: WatchKind): boolean {
  return !!a && a.id === id && a.kind === kind;
}

/** Beim Betreten einer Watch-Seite aufrufen (Video-ID + Art). */
export function recordWatch(id: string, kind: WatchKind): void {
  if (same(entries[cursor], id, kind)) return; // schon aktuell (z. B. ?t=-Reload)
  if (cursor > 0 && same(entries[cursor - 1], id, kind)) {
    cursor -= 1; // Zurück (Player-Button oder Browser-Back)
    return;
  }
  if (cursor < entries.length - 1 && same(entries[cursor + 1], id, kind)) {
    cursor += 1; // Vorwärts entlang des bestehenden Verlaufs
    return;
  }
  entries = [...entries.slice(0, cursor + 1), { id, kind }]; // neuer Sprung
  cursor = entries.length - 1;
}

/** Ziel-Pfad je Eintrag: föderiert → /remote, sonst → /watch. */
export function watchUrl(e: WatchEntry): string {
  return e.kind === 'remote' ? `/remote/${e.id}` : `/watch/${e.id}`;
}

// Reaktive Getter (lesen $state → Verbraucher aktualisieren sich automatisch)
export const watchNav = {
  get hasPrev(): boolean {
    return cursor > 0;
  },
  /** Vorheriger Eintrag im Verlauf (oder null). */
  get prev(): WatchEntry | null {
    return cursor > 0 ? entries[cursor - 1] : null;
  },
  /** Nächster Eintrag, FALLS zuvor zurückgesprungen wurde (oder null). */
  get forward(): WatchEntry | null {
    return cursor >= 0 && cursor < entries.length - 1 ? entries[cursor + 1] : null;
  },
};
