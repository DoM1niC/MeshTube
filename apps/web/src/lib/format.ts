import { getLocale, t } from '#lib/i18n/index.svelte.ts';

// Intl-Formatter je Sprache cachen (Erzeugung ist teuer; Locale wechselt selten)
const rtfCache = new Map<string, Intl.RelativeTimeFormat>();
const numCache = new Map<string, Intl.NumberFormat>();
function rtfFor(locale: string): Intl.RelativeTimeFormat {
  let f = rtfCache.get(locale);
  if (!f) {
    f = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    rtfCache.set(locale, f);
  }
  return f;
}
function numFor(locale: string): Intl.NumberFormat {
  let f = numCache.get(locale);
  if (!f) {
    f = new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-US', { maximumFractionDigits: 1 });
    numCache.set(locale, f);
  }
  return f;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatRelativeTime(timestamp: number): string {
  const locale = getLocale();
  const rtf = rtfFor(locale);
  const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(diffSeconds);
  if (abs < 60) return t('common.justNow');
  if (abs < 3600) return rtf.format(Math.trunc(diffSeconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.trunc(diffSeconds / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.trunc(diffSeconds / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(Math.trunc(diffSeconds / (86400 * 30)), 'month');
  return rtf.format(Math.trunc(diffSeconds / (86400 * 365)), 'year');
}

export function formatViews(n: number): string {
  const compactNumber = numFor(getLocale());
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n < 1000) return String(Math.trunc(n));
  // 999 950 rundet auf „1000 k" — ab dort schon in Millionen
  if (n < 999_950) return `${compactNumber.format(n / 1000)} k`;
  return `${compactNumber.format(n / 1_000_000)} M`;
}

/** BCP-47-Tag der Oberflächensprache für toLocale*-Aufrufe und Intl */
export function intlLocale(): string {
  return getLocale() === 'de' ? 'de-DE' : 'en-US';
}

/** Datum + Uhrzeit kompakt (Tabellen, Protokolle) in der Oberflächensprache */
export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(intlLocale());
}

// Datumsformate ebenfalls je Sprache cachen: toLocaleString MIT Optionen baut
// bei jedem Aufruf einen neuen Formatierer — der Chat ruft das je Zeile zweimal
// (Uhrzeit + Tooltip), bei jedem Verlauf für bis zu 250 Zeilen.
const dateCache = new Map<string, Intl.DateTimeFormat>();
function dateFor(name: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = intlLocale();
  const key = `${name}:${locale}`;
  let f = dateCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    dateCache.set(key, f);
  }
  return f;
}

const EXACT: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

/**
 * Exaktes Datum + Uhrzeit für Hover-Tooltips (locale-abhängig). `seconds` für
 * Chat-Nachrichten: Dort fallen viele in dieselbe Minute.
 */
export function formatExactDateTime(timestamp: number, { seconds = false } = {}): string {
  const text = seconds
    ? dateFor('exact-s', { ...EXACT, second: '2-digit' }).format(timestamp)
    : dateFor('exact', EXACT).format(timestamp);
  return getLocale() === 'de' ? `${text} Uhr` : text;
}

/** Nur Stunde:Minute (Chat-Zeitstempel) */
export function formatClockTime(timestamp: number): string {
  return dateFor('clock', { hour: '2-digit', minute: '2-digit' }).format(timestamp);
}

/** Lokaler Tagesbeginn — zwei Zeitpunkte liegen am selben Tag, wenn er gleich ist. */
export function startOfDay(timestamp: number): number {
  return new Date(timestamp).setHours(0, 0, 0, 0);
}

/**
 * Beschriftung eines Tages-Trenners im Chat: in den letzten sechs Tagen der
 * Wochentag („Samstag"), davor das Datum mit Wochentag. Bewusst ohne
 * „Heute"/„Gestern" — die Zeile bleibt stehen und stimmte nach Mitternacht nicht mehr.
 */
export function formatDayLabel(timestamp: number, now = Date.now()): string {
  const age = startOfDay(now) - startOfDay(timestamp);
  // 6,5 statt 6 Tage: Mit einer Zeitumstellung dazwischen ist ein Tag 23 oder 25 h lang.
  if (age >= 0 && age < 6.5 * 86_400_000) {
    return dateFor('weekday', { weekday: 'long' }).format(timestamp);
  }
  return dateFor('day', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(timestamp);
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(getLocale() === 'de' ? 'de-DE' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

// Dateigrößen (binär, 1024er-Stufen); -1 steht projektweit für „unbegrenzt".
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 0) return '∞';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${getLocale() === 'de' ? text.replace('.', ',') : text} ${units[unit]}`;
}

// Eingaben wie „5 GB", „500mb", „1,5 T" oder „∞" → Bytes (-1 = unbegrenzt).
// Zahl OHNE Einheit wird als GB gelesen (häufigster Fall bei Kontingenten).
// null = nicht parsebar.
export function parseBytes(input: string): number | null {
  const raw = input.trim().toLowerCase().replace(',', '.');
  if (raw === '' || raw === '∞' || raw === 'unbegrenzt' || raw === '-1') return -1;
  const match = /^([\d.]+)\s*(b|kb|k|mb|m|gb|g|tb|t|pb|p)?$/.exec(raw);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = match[2] ?? 'g';
  const power =
    unit === 'b'
      ? 0
      : unit.startsWith('k')
        ? 1
        : unit.startsWith('m')
          ? 2
          : unit.startsWith('g')
            ? 3
            : unit.startsWith('t')
              ? 4
              : 5;
  return Math.round(value * 1024 ** power);
}
