// Links in den Shorts-Swipe-Feed dürfen dessen DATEN nicht vorladen.
//
// Global lädt SvelteKit einen Link schon beim Überfahren vor, auf dem Handy
// beim ersten Berühren (`data-sveltekit-preload-data="hover"` in app.html).
// Beim Swipe-Feed ist das nicht harmlos: Sein Load ruft eine Feed-Seite ab, und
// der Server merkt sich jede ausgelieferte Seite (feed_impressions). Jeder Touch
// auf eine Short-Karte — beim Scrollen, beim Wischen durch die Reihe, beim
// Pull-to-Refresh — lieferte so heimlich 24 Shorts aus. Die galten danach in
// der Swipe-Sitzung als „schon dran", obwohl sie nie jemand gesehen hatte, und
// stempelten die Shorts-Reihe der Startseite zurück (dieselben Shorts nach
// jedem Neuladen). Vorgeladen wird deshalb nur noch der Code der Seite.

const SWIPE_FEED_LINK = {
  'data-sveltekit-preload-data': 'off',
  'data-sveltekit-preload-code': 'hover',
} as const;

/** Vorlade-Attribute für einen Link — nur bei Zielen im Swipe-Feed gesetzt. */
export function swipeFeedLink(href: string): Partial<typeof SWIPE_FEED_LINK> {
  return /^\/shorts(?:[/?#]|$)/.test(href) ? SWIPE_FEED_LINK : {};
}
