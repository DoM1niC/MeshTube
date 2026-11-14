// Anmeldeseite MIT Rücksprung: Wer als Gast liken, abonnieren oder kommentieren
// will, landete nach der Anmeldung auf der Startseite — das Video war weg.
// Die Anmeldeseite nimmt `?next=` nur als eigenen relativen Pfad bis 300 Zeichen
// an; längere Adressen (lange Suche) gehen deshalb ohne Rücksprung.
import { page } from '$app/state';

/** Für Loader, die die Adresse als Parameter haben. */
export function loginPath(url: { pathname: string; search: string }): string {
  const here = url.pathname + url.search;
  if (here === '/' || url.pathname === '/login' || here.length > 300) return '/login';
  return `/login?next=${encodeURIComponent(here)}`;
}

/** Für Komponenten und Handler: Rücksprung zur gerade offenen Seite. */
export function loginHref(): string {
  return loginPath(page.url);
}
