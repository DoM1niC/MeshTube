// Fremde Links gehören in der App in den BROWSER, nicht in die WebView.
//
// Ohne das navigiert die WebView von der SPA weg und lädt die fremde Seite an
// ihrer Stelle. Bei föderierten Inhalten („Auf PeerTube ansehen") ist das
// besonders unangenehm: Die fremde Seite bringt ihren eigenen Player mit, der
// PiP-Wunsch unseres zuletzt laufenden Players steht aber noch. Bei der
// Home-Geste landet dann die fremde Seite im PiP-Fenster, und nach dem Beenden
// bleibt das Video schwarz — die SPA samt `<video>` wurde ja ersetzt. Dazu
// kommt: Ohne Adressleiste und Tabs sitzt der Nutzer auf der fremden Seite fest.
//
// Warum ein einziger Handler am `document` und nicht zehn umgebaute Links:
// Externe Links entstehen zum großen Teil ERST ZUR LAUFZEIT — `chatText` und
// `descriptionText` (siehe `#lib/emoji.ts`) bauen aus URLs in Kommentaren,
// Beschreibungen und Chat-Nachrichten `<a target="_blank">`. Die ließen sich
// einzeln gar nicht erfassen.

import { getInstanceUrl, isApp } from './api';
import { nativeOpenExternal } from './native';

/**
 * Zeigt dieser Link nach draußen? Rückgabe ist die absolute URL, sonst null.
 *
 * „Innen" sind zwei Herkünfte: die WebView selbst (`http://localhost` — dort
 * liegt die SPA) und die verbundene Instanz. Deren Watch-Seiten und Medien-URLs
 * sind der eigene Inhalt der App und dürfen nicht nach außen wandern.
 */
function externalTarget(anchor: HTMLAnchorElement): string | null {
  const href = anchor.getAttribute('href');
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, location.href);
  } catch {
    return null; // mailto:, tel:, kaputte href — nicht unsere Sache
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.origin === location.origin) return null;
  const instance = getInstanceUrl();
  if (instance) {
    try {
      if (url.origin === new URL(instance).origin) return null;
    } catch {
      /* ungültig gespeicherte Instanz-URL → wie „keine" behandeln */
    }
  }
  return url.href;
}

/**
 * Klicks auf fremde Links abfangen und nativ öffnen. Gibt die Abmeldefunktion
 * zurück. Im Web ein No-op — dort ist `target="_blank"` genau richtig.
 */
export function initExternalLinks(): () => void {
  if (!isApp() || typeof document === 'undefined') return () => {};
  const onClick = (event: MouseEvent): void => {
    // Hat schon jemand anderes übernommen (Dialog, Router)? Dann Finger weg.
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const url = externalTarget(anchor);
    if (!url) return;
    // Erst abfangen, wenn die native Seite den Link WIRKLICH übernimmt — in
    // einem älteren App-Build ohne `openExternal` wäre er sonst tot.
    if (!nativeOpenExternal(url)) return;
    event.preventDefault();
  };
  document.addEventListener('click', onClick);
  return () => document.removeEventListener('click', onClick);
}
