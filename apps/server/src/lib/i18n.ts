// Meldungen in der Sprache des Aufrufers (gettext-Stil).
//
// Der DEUTSCHE Text im Code ist zugleich der Schlüssel: `throw new ApiError(404,
// 'NOT_FOUND', 'Video nicht gefunden.')` bleibt so lesbar wie bisher,
// `i18n/en.ts` ordnet ihm die englische Fassung zu. Werte stehen als {name} im
// Text und kommen als params dazu — ein fertig eingesetzter Text ließe sich
// nicht mehr nachschlagen. Übersetzt wird erst beim Ausliefern (Error-Handler,
// Fehlerantworten, WebSockets), dort ist bekannt, wer fragt.
//
// tests/i18nMessages.test.ts erzwingt, dass jede ausgelieferte Meldung eine
// englische Fassung hat — und keine übrig bleibt, die niemand mehr benutzt.
import { localeFromAcceptLanguage, type Locale } from '@meshtube/shared/constants';
import { en } from '../i18n/en.js';

export type { Locale };

/** Platzhalterwert; eine Funktion formatiert erst in der Zielsprache (Zahlen, Größen). */
export type MsgParam = string | number | ((locale: Locale) => string);
export type MsgParams = Record<string, MsgParam>;

/** Übersetzbare Meldung für Wege, die erst später ausgeliefert werden (Dienst → Route). */
export interface Msg {
  text: string;
  params?: MsgParams;
}

export function msg(text: string, params?: MsgParams): Msg {
  return { text, params };
}

export interface LocaleSource {
  headers: Record<string, string | string[] | undefined>;
  query?: unknown;
}

/**
 * Sprache einer Anfrage: `?lang=` (WebSockets der App — dort lassen sich keine
 * Header setzen), dann die manuelle Wahl aus dem Cookie `mt_locale`, dann
 * Accept-Language. Ganz ohne Angabe (Skripte, Tests) bleibt es beim bisherigen
 * Deutsch.
 */
export function localeOf(req: LocaleSource): Locale {
  const query = req.query as { lang?: unknown } | undefined;
  if (query?.lang === 'de' || query?.lang === 'en') return query.lang;
  const cookie = String(req.headers.cookie ?? '').match(/(?:^|;\s*)mt_locale=(de|en)\b/)?.[1];
  if (cookie === 'de' || cookie === 'en') return cookie;
  const accept = req.headers['accept-language'];
  if (!accept) return 'de';
  return localeFromAcceptLanguage(Array.isArray(accept) ? accept.join(',') : accept);
}

/**
 * Wie localeOf, aber `null`, wenn die Anfrage gar nichts über die Sprache sagt —
 * zum MERKEN (users.locale): Ein Skript ohne Header soll die Wahl eines
 * Nutzers nicht auf Deutsch zurücksetzen.
 */
export function explicitLocaleOf(req: LocaleSource): Locale | null {
  const query = req.query as { lang?: unknown } | undefined;
  const cookie = /(?:^|;\s*)mt_locale=(de|en)\b/.test(String(req.headers.cookie ?? ''));
  const said = query?.lang === 'de' || query?.lang === 'en' || cookie;
  return said || req.headers['accept-language'] ? localeOf(req) : null;
}

/** Meldung in der Zielsprache; unbekannte Texte bleiben, wie sie sind. */
export function tr(message: string | Msg, locale: Locale, params?: MsgParams): string {
  const text = typeof message === 'string' ? message : message.text;
  const values = typeof message === 'string' ? params : (message.params ?? params);
  const template = locale === 'en' ? (en[text] ?? text) : text;
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (all, name: string) => {
    const value = values[name];
    if (value === undefined) return all;
    return typeof value === 'function' ? value(locale) : String(value);
  });
}
