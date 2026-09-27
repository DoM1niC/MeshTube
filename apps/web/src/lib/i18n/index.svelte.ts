// Leichtgewichtige Mehrsprachigkeit (Deutsch/Englisch).
//
// - Erkennung: Server über Accept-Language (hooks.server.ts → +layout.server.ts),
//   App-Build/Client über navigator.language. Fallback ist IMMER Englisch.
// - Nutzung in Komponenten:  import { t } from '$lib/i18n';  →  {t('nav.home')}
//   t() liest den reaktiven Locale-State — bei Sprachwechsel rendert alles neu.
// - Platzhalter: t('videos.count', { n: 5 }) ersetzt {n} im Text.
// - Fehlende Übersetzung: fällt pro Key auf Englisch zurück (Typen erzwingen
//   ohnehin identische Key-Mengen), unbekannter Key → Key selbst (sichtbar).
// - Wörterbücher werden NACHGELADEN (loadLocale): Beide zusammen waren der
//   größte Brocken im Start-Bundle (38 von 150 kB gzip) — jede Seite lud die
//   Sprache mit, die sie nicht anzeigt. Das Root-Layout lädt die aktive Sprache
//   vor dem ersten Rendern (routes/+layout.ts), ein Wechsel lädt erst und
//   schaltet dann um (changeLocale).
import type { en } from './en';

export type Locale = 'de' | 'en';
export type MessageKey = keyof typeof en;
type Dictionary = Record<MessageKey, string>;

const LOADERS: Record<Locale, () => Promise<Dictionary>> = {
  de: () => import('./de').then((m) => m.de),
  en: () => import('./en').then((m) => m.en),
};
const dicts: Partial<Record<Locale, Dictionary>> = {};
// Zählt geladene Wörterbücher: t() hängt daran, damit ein später
// eintreffendes Wörterbuch die schon gerenderten Texte nachzieht
const loaded = $state({ count: 0 });

/** Wörterbuch einer Sprache laden (einmalig; danach sofort erfüllt). */
export async function loadLocale(locale: Locale): Promise<void> {
  if (dicts[locale]) return;
  dicts[locale] = await LOADERS[locale]();
  loaded.count++;
}

export const SUPPORTED_LOCALES: Locale[] = ['de', 'en'];

// Browser-/Header-Sprache → unterstützte Locale; alles außer Deutsch → Englisch.
export function resolveLocale(input: string | null | undefined): Locale {
  const lang = (input ?? '').trim().toLowerCase();
  if (lang === 'de' || lang.startsWith('de-')) return 'de';
  return 'en';
}

// Gerätesprache im Client (App-Build ohne SSR): navigator.languages (bevorzugte
// Reihenfolge des Systems) durchsuchen — Deutsch, wenn das System Deutsch ist,
// sonst Englisch. navigator.language allein ist in Android-WebViews oft „en-US",
// die Liste spiegelt aber die echten Systemsprachen.
export function resolveBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => resolveLocale(l) === 'de') ? 'de' : 'en';
}

// Accept-Language-Header (q-Werte beachten) → Locale. Fallback Englisch.
export function localeFromAcceptLanguage(header: string | null): Locale {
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

// Reaktiver Locale-State (Svelte 5 Rune in einem .svelte.ts-Modul) — im Client.
const state = $state<{ locale: Locale }>({ locale: 'en' });

// Auf dem Server teilen sich ALLE gleichzeitigen Anfragen dieses Modul. Ein
// gemeinsamer Zustand hieße: Zwischen setLocale() im Hook und dem Rendern
// liegen die awaits der Ladefunktionen — rendert dazwischen eine Anfrage mit
// anderer Sprache, bekommt die erste deren Texte. hooks.server.ts hinterlegt
// deshalb die Sprache der LAUFENDEN Anfrage (AsyncLocalStorage) — node:*
// bleibt so aus dem Client-Bundle.
let requestLocale: (() => Locale | undefined) | null = null;

/** Nur Server: Quelle der Sprache der laufenden Anfrage. */
export function setRequestLocaleSource(source: () => Locale | undefined): void {
  requestLocale = source;
}

export function getLocale(): Locale {
  return requestLocale?.() ?? state.locale;
}

// Manuell gewählte Sprache: persistiert in Cookie (der Server liest sie beim
// nächsten SSR VOR Accept-Language → kein Sprach-Flackern) UND localStorage
// (für den App-Build ohne SSR). Ohne gespeicherte Wahl gilt die Browser-Sprache.
const LOCALE_KEY = 'mt_locale';

export function setLocale(locale: Locale, persist = false): void {
  // Nicht geladen (sollte nicht vorkommen — Aufrufer laden vorher)? Nachholen;
  // der Zähler in loadLocale zieht die Texte dann nach
  if (!dicts[locale]) void loadLocale(locale);
  state.locale = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
    if (persist) {
      try {
        localStorage.setItem(LOCALE_KEY, locale);
      } catch {
        /* localStorage evtl. gesperrt */
      }
      document.cookie = `${LOCALE_KEY}=${locale};path=/;max-age=31536000;samesite=lax`;
    }
  }
}

/** Sprache wechseln (Einstellungen): erst laden, dann umschalten — kein Aufblitzen der Keys. */
export async function changeLocale(locale: Locale, persist = false): Promise<void> {
  await loadLocale(locale);
  setLocale(locale, persist);
}

// Gespeicherte Wahl im Client (localStorage bzw. Cookie); null = keine → Browser.
export function storedLocale(): Locale | null {
  if (typeof document === 'undefined') return null;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LOCALE_KEY);
  } catch {
    /* ignore */
  }
  raw ??= document.cookie.match(/(?:^|;\s*)mt_locale=(\w+)/)?.[1] ?? null;
  return raw === 'de' || raw === 'en' ? raw : null;
}

// Server (hooks): gespeicherte Wahl aus dem Cookie-Wert.
export function localeFromCookie(value: string | null | undefined): Locale | null {
  return value === 'de' || value === 'en' ? value : null;
}

/** Übersetzung mit optionalen {platzhalter}-Parametern. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  void loaded.count;
  let text = dicts[getLocale()]?.[key] ?? dicts.en?.[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}
