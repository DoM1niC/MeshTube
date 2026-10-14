// Emoji-Palette des Pickers — NACHGELADEN.
//
// Die vollständige Palette (rund 1900 Emojis samt deutscher und englischer
// Suchbegriffe) ist ~65 kB gzip. Das gehört nicht in den Bundle, den jede Seite
// lädt: `#lib/emoji` wird beim Rendern JEDER Chat- und Kommentarzeile importiert,
// die Palette braucht dagegen nur, wer den Picker öffnet oder `:name` tippt.
// Deshalb liegt sie in `#lib/emojiData` und wird von hier dynamisch geholt.
//
// Runes-Modul (`.svelte.ts`), damit `$derived`-Ausdrücke in den Komponenten nach
// dem Nachladen automatisch neu rechnen.

type EmojiCategory = { label: string; emojis: string[] };
type Palette = {
  categories: EmojiCategory[];
  keywords: Record<string, string>;
  all: string[];
};

let palette = $state<Palette | null>(null);
let pending: Promise<void> | null = null;

/**
 * Palette laden (idempotent, parallele Aufrufe teilen sich denselben Import).
 * Vor dem Öffnen des Pickers bzw. beim ersten `:` aufrufen.
 */
export function loadEmojiPalette(): Promise<void> {
  if (palette) return Promise.resolve();
  pending ??= import('#lib/emojiData.ts')
    .then((mod) => {
      palette = {
        categories: mod.EMOJI_CATEGORIES,
        keywords: mod.EMOJI_KEYWORDS,
        all: mod.EMOJI_CATEGORIES.flatMap((c) => c.emojis),
      };
    })
    .catch(() => {
      // Nachladen fehlgeschlagen (offline) → nächster Versuch darf es erneut probieren
      pending = null;
    });
  return pending;
}

/** true, sobald die Palette da ist (für Ladehinweise). */
export function emojiPaletteReady(): boolean {
  return palette !== null;
}

/** Kategorien in Unicode-Reihenfolge; leer, solange nicht geladen. */
export function emojiCategories(): EmojiCategory[] {
  return palette?.categories ?? [];
}

/** Kanonischer Shortcode eines Emojis (erstes Keyword), z. B. 🍺 → "beer-mug". */
export function emojiShortcode(emoji: string): string {
  return (palette?.keywords[emoji] ?? '').split(' ')[0] ?? '';
}

/** Palette nach Keyword durchsuchen — Präfix-Treffer zuerst, dann Teiltreffer. */
export function searchEmojis(query: string, limit = 80): string[] {
  const data = palette;
  const q = query.trim().toLowerCase();
  if (!data || !q) return [];
  const prefix: string[] = [];
  const other: string[] = [];
  for (const emoji of data.all) {
    if (prefix.length >= limit) break;
    const words = (data.keywords[emoji] ?? '').split(' ');
    if (words.some((w) => w.startsWith(q))) prefix.push(emoji);
    else if (other.length < limit && words.some((w) => w.includes(q))) other.push(emoji);
  }
  return [...prefix, ...other].slice(0, limit);
}

/**
 * :name-Autovervollständigung — `query` ist der Text hinter dem `:` (ohne `:`).
 * Liefert Treffer als { emoji, code } (exakte Wort-Treffer zuerst, dann Präfix).
 */
export function matchEmojiShortcodes(query: string, limit = 8): { emoji: string; code: string }[] {
  const data = palette;
  const q = query.trim().toLowerCase();
  if (!data || q.length < 2) return [];
  const exact: { emoji: string; code: string }[] = [];
  const prefix: { emoji: string; code: string }[] = [];
  for (const emoji of data.all) {
    if (exact.length >= limit) break;
    const words = (data.keywords[emoji] ?? '').split(' ');
    const code = words[0] ?? '';
    if (words.includes(q)) exact.push({ emoji, code });
    else if (prefix.length < limit && words.some((w) => w.startsWith(q)))
      prefix.push({ emoji, code });
  }
  return [...exact, ...prefix].slice(0, limit);
}
