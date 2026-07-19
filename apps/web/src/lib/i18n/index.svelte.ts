// Leichtgewichtige Mehrsprachigkeit (Deutsch/Englisch).
//
// - Erkennung: Server über Accept-Language (hooks.server.ts → +layout.server.ts),
//   App-Build/Client über navigator.language. Fallback ist IMMER Englisch.
// - Nutzung in Komponenten:  import { t } from '$lib/i18n';  →  {t('nav.home')}
//   t() liest den reaktiven Locale-State — bei Sprachwechsel rendert alles neu.
// - Platzhalter: t('videos.count', { n: 5 }) ersetzt {n} im Text.
// - Fehlende Übersetzung: fällt pro Key auf Englisch zurück (Typen erzwingen
//   ohnehin identische Key-Mengen), unbekannter Key → Key selbst (sichtbar).
import { de } from './de';
import { en } from './en';

export type Locale = 'de' | 'en';
export type MessageKey = keyof typeof en;

const DICTS: Record<Locale, Record<MessageKey, string>> = { de, en };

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
      const q = params
        .map((p) => p.trim())
        .find((p) => p.startsWith('q='));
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

// Reaktiver Locale-State (Svelte 5 Rune in einem .svelte.ts-Modul).
// SSR: das Root-Layout setzt die servererkannte Locale synchron vor dem
// Rendern der Kinder; im Client bleibt sie danach stabil.
const state = $state<{ locale: Locale }>({ locale: 'en' });

export function getLocale(): Locale {
  return state.locale;
}

// Manuell gewählte Sprache: persistiert in Cookie (der Server liest sie beim
// nächsten SSR VOR Accept-Language → kein Sprach-Flackern) UND localStorage
// (für den App-Build ohne SSR). Ohne gespeicherte Wahl gilt die Browser-Sprache.
const LOCALE_KEY = 'mt_locale';

export function setLocale(locale: Locale, persist = false): void {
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
  const dict = DICTS[state.locale];
  let text = dict[key] ?? en[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}
