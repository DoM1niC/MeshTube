// Laufzeit-Konstanten OHNE Zod — für das Web über `@meshtube/shared/constants`.
//
// Grund: Jeder Aufruf `z.object(...)` auf oberster Ebene von index.ts zählt für
// den Bundler als Seiteneffekt. Wer auch nur EINE Konstante aus
// `@meshtube/shared` holt, zieht deshalb ganz Zod (~26 kB gzip) mit — und
// CAST_QUEUE_LIMIT hängt am Cast-Empfänger im Start-Bundle, also auf JEDER
// Seite. index.ts re-exportiert alles hier; Server und Runner bleiben beim
// Hauptpfad. Hier nichts importieren, was Zod mitbringt.

// Instanz-Rollen: 'moderator' darf moderieren (Meldungen, Videos/Kanäle/Nutzer
// sperren bzw. löschen, Kommentare/Chat), aber keine Instanz-Verwaltung
// (Einstellungen, Runner, Rollen, Kontingente).
export const userRoles = ['admin', 'moderator', 'user'] as const;
export type UserRole = (typeof userRoles)[number];

export function isModeratorRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'moderator';
}

// ── Transcoding-Optionen (Runner) ─────────────────────────────────────
export const uploadFormatOptions = ['mp4', 'mkv', 'webm', 'mov'] as const;
export const transcodePresets = [
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
] as const;
export type TranscodePreset = (typeof transcodePresets)[number];
// Auswählbare Ladder-Stufen (Höhen) für die Admin-UI
export const transcodeLadderHeights = [2160, 1440, 1080, 720, 480, 360, 240] as const;

/** Werkseinstellung der Akzentfarbe (MeshTube-Rot) — Server-Default und der
 *  „Zurücksetzen"-Knopf im Admin teilen sich diesen Wert. rose-600: Weiß darauf
 *  6:1 (WCAG AA verlangt 4,5:1); das frühere #f43f5e kam nur auf 3,7:1, Schrift
 *  auf Akzent-Schaltflächen war zu blass. App-Icon und Favicon behalten das
 *  Markenrosa (Grafik: 3:1 genügt). */
export const DEFAULT_ACCENT_COLOR = '#e11d48';

// Soziale Netzwerke / Messenger, die als Kanal-Kontakt hinterlegt werden können.
// Reihenfolge = Reihenfolge im Editor-Dropdown.
export const channelLinkPlatforms = [
  'website',
  'mastodon',
  'matrix',
  'peertube',
  'x',
  'facebook',
  'instagram',
  'youtube',
  'tiktok',
  'github',
  'telegram',
  'discord',
  'signal',
  'linkedin',
  'email',
  'other',
] as const;
export type ChannelLinkPlatform = (typeof channelLinkPlatforms)[number];

// ── Reaktionen auf Chatnachrichten ───────────────────────────────────
// Bewusst eine kleine, feste Auswahl (wie bei YouTube): frei wählbare Emojis
// würden die Zähler-Zeile unter jeder Nachricht endlos wachsen lassen.
export const chatReactionEmojis = ['❤️', '😂', '😮', '🎉', '👍', '🔥'] as const;
export type ChatReactionEmoji = (typeof chatReactionEmojis)[number];

// API-Token-Scopes (Bedeutung: docs/api-tokens.md)
export const apiTokenScopes = [
  'live:read',
  'live:write',
  'videos:read',
  'videos:write',
  'channels:read',
  'channels:write',
  'upload:write',
] as const;
export type ApiTokenScope = (typeof apiTokenScopes)[number];

// ── Auf dem Fernseher abspielen ──
/** Höchstens so viele Einträge hält die Warteschlange des Fernsehers. */
export const CAST_QUEUE_LIMIT = 50;

// ── Gemeinsam ansehen ──
/** Höchstlänge einer Chat-Nachricht in der Party. */
export const PARTY_CHAT_MAX_LENGTH = 300;

// ── Sprache (Web + Server) ────────────────────────────────────────────
// Eine Stelle für die Erkennung: Das Web rendert danach, der Server wählt
// damit die Sprache seiner Meldungen (apps/server/src/lib/i18n.ts).

export type Locale = 'de' | 'en';

/** Sprach-Tag → unterstützte Sprache; alles außer Deutsch → Englisch. */
export function resolveLocale(input: string | null | undefined): Locale {
  const lang = (input ?? '').trim().toLowerCase();
  if (lang === 'de' || lang.startsWith('de-')) return 'de';
  return 'en';
}

/** Accept-Language-Header (q-Werte beachten) → Sprache. Fallback Englisch. */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return 'en';
  const ranked = header
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: (tag ?? '').toLowerCase(), q: q ? Number(q.slice(2)) || 0 : 1 };
    })
    .filter((e) => e.tag)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of ranked) {
    if (tag === 'de' || tag.startsWith('de-')) return 'de';
    if (tag === 'en' || tag.startsWith('en-') || tag === '*') return 'en';
  }
  return 'en';
}
