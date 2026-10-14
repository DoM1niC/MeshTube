// Leichtgewichtige Mehrsprachigkeit (Deutsch/Englisch).
//
// - Erkennung: Server über Accept-Language (hooks.server.ts → +layout.server.ts),
//   App-Build/Client über navigator.language. Fallback ist IMMER Englisch.
// - Nutzung in Komponenten:  import { t } from '#lib/i18n/index.svelte.ts';  →  {t('nav.home')}
//   t() liest den reaktiven Locale-State — bei Sprachwechsel rendert alles neu.
// - Platzhalter: t('videos.count', { n: 5 }) ersetzt {n} im Text.
// - Fehlende Übersetzung: fällt pro Key auf Englisch zurück (Typen erzwingen
//   ohnehin identische Key-Mengen), unbekannter Key → Key selbst (sichtbar).
// - Wörterbücher werden NACHGELADEN (loadLocale): Beide zusammen waren der
//   größte Brocken im Start-Bundle (38 von 150 kB gzip) — jede Seite lud die
//   Sprache mit, die sie nicht anzeigt. Das Root-Layout lädt die aktive Sprache
//   vor dem ersten Rendern (routes/+layout.ts), ein Wechsel lädt erst und
//   schaltet dann um (changeLocale).
// - Je Sprache zwei Teile: der KERN (jede Seite) und die VERWALTUNG (Texte nur
//   für Admin, Studio, Upload, API-Token — gut die Hälfte aller Schlüssel).
//   Deren Layouts/Loader rufen loadManageTexts(), alle anderen Seiten laden den
//   Teil nie. Welcher Schlüssel wohin gehört, prüft scripts/i18n-split.mjs vor
//   jedem Build über den Import-Graphen; auf dem Server liegen beide Teile.
import type { en } from './en';
import type { enManage } from './en-manage';
// Erkennung teilt sich das Web mit dem Server (Sprache seiner Meldungen)
import { localeFromAcceptLanguage, resolveLocale, type Locale } from '@meshtube/shared/constants';

export { localeFromAcceptLanguage, resolveLocale };
export type { Locale };
export type MessageKey = keyof typeof en | keyof typeof enManage;
type Dictionary = Partial<Record<MessageKey, string>>;
export type DictionaryPart = 'core' | 'manage';

const LOADERS: Record<Locale, Record<DictionaryPart, () => Promise<Dictionary>>> = {
  de: {
    core: () => import('./de').then((m) => m.de),
    manage: () => import('./de-manage').then((m) => m.deManage),
  },
  en: {
    core: () => import('./en').then((m) => m.en),
    manage: () => import('./en-manage').then((m) => m.enManage),
  },
};
const dicts: Partial<Record<Locale, Dictionary>> = {};
const loadedParts: Record<Locale, Set<DictionaryPart>> = { de: new Set(), en: new Set() };
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- laufende Ladevorgänge, kein UI-Zustand
const pending = new Map<string, Promise<void>>();
// Zählt geladene Wörterbücher: t() hängt daran, damit ein später
// eintreffendes Wörterbuch die schon gerenderten Texte nachzieht
const loaded = $state({ count: 0 });

/** Teil eines Wörterbuchs laden (einmalig; danach sofort erfüllt). */
export function loadLocale(locale: Locale, part: DictionaryPart = 'core'): Promise<void> {
  if (loadedParts[locale].has(part)) return Promise.resolve();
  const id = `${locale}:${part}`;
  let job = pending.get(id);
  if (!job) {
    job = LOADERS[locale][part]()
      .then((dict) => {
        dicts[locale] = { ...dicts[locale], ...dict };
        loadedParts[locale].add(part);
        loaded.count++;
      })
      .finally(() => pending.delete(id));
    pending.set(id, job);
  }
  return job;
}

/** Verwaltungsteil der aktiven Sprache — Layouts/Loader von Admin, Studio, Upload, API-Token. */
export function loadManageTexts(): Promise<void> {
  return loadLocale(getLocale(), 'manage');
}

export const SUPPORTED_LOCALES: Locale[] = ['de', 'en'];

// Gerätesprache im Client (App-Build ohne SSR): navigator.languages (bevorzugte
// Reihenfolge des Systems) durchsuchen — Deutsch, wenn das System Deutsch ist,
// sonst Englisch. navigator.language allein ist in Android-WebViews oft „en-US",
// die Liste spiegelt aber die echten Systemsprachen.
export function resolveBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => resolveLocale(l) === 'de') ? 'de' : 'en';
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
  // Alle Teile, die für die bisherige Sprache geladen waren
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokale Wegwerf-Menge
  const parts = new Set<DictionaryPart>(['core', ...loadedParts[getLocale()]]);
  await Promise.all([...parts].map((part) => loadLocale(locale, part)));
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
  const locale = getLocale();
  let text = dicts[locale]?.[key] ?? dicts.en?.[key];
  if (text === undefined) {
    // Schlüssel aus dem Verwaltungsteil, der hier (noch) nicht geladen ist —
    // nachladen statt einen Schlüssel zu zeigen; der Zähler zieht nach. Die
    // Build-Prüfung verhindert das für normale Seiten, das hier ist nur Netz.
    if (!loadedParts[locale].has('manage') && typeof window !== 'undefined') {
      void loadLocale(locale, 'manage');
      return '';
    }
    text = key;
  }
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}
