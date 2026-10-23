// Zentraler API-/URL-Layer.
//
// Heute reine Durchreicher: apiFetch === fetch, resolveUrl === Identität,
// Anmeldung über das Session-Cookie (same-origin, relative Pfade über SSR-/
// Vite-Proxy). Die Helfer bleiben trotzdem die EINE Stelle, über die jede
// fetch- und Medien-URL läuft — soll sich die Basis-URL einmal ändern (eigene
// API-Domain, Medien woanders), passiert das hier und nicht an ~190 Aufrufern.
// Neue fetch-/Medien-Stellen deshalb weiter über diese Helfer.

import { getLocale } from '#lib/i18n/index.svelte.ts';

// ── URL-Auflösung ───────────────────────────────────────────────────────────

/**
 * Server-Pfad ('/media/…', '/api/…') als ladbare URL. Absolute URLs (http…,
 * data:…) und null bleiben unverändert; relative Pfade gelten gegen den
 * eigenen Origin und bleiben deshalb ebenfalls, wie sie sind.
 */
export function resolveUrl(path: string): string;
export function resolveUrl(path: string | null): string | null;
export function resolveUrl(path: string | null): string | null {
  return path;
}

/** Absolute, TEILBARE Seiten-URL (Teilen-Dialog, Zwischenablage, QR-Code). */
export function pageUrl(path: string): string {
  return typeof location !== 'undefined' ? location.origin + path : path;
}

/**
 * Download-URL eines Videos. Bewusst IMMER über den API-Origin, nie über
 * MEDIA_BASE_URL: /api/v1/… ist eine API-Route, keine Mediendatei — auf einer
 * reinen CDN-/Bucket-Domain liefe sie ins Leere (404). Die Route erzwingt
 * außerdem die Download-Schalter, die ein CDN nicht kennt.
 */
export function downloadUrl(videoId: string): string {
  return resolveUrl(`/api/v1/videos/${videoId}/download`);
}

/**
 * Baut die WebSocket-URL zu einem Server-Pfad (z. B. Livechat) — relativ zum
 * aktuellen Origin (Cookie-Auth, Vite-/Reverse-Proxy mit ws:true).
 */
export function wsUrl(path: string): string {
  // Sprache für Fehlermeldungen des Servers — am Handshake lassen sich keine
  // Header setzen
  const withLang = `${path}${path.includes('?') ? '&' : '?'}lang=${getLocale()}`;
  if (typeof location === 'undefined') return withLang;
  return location.origin.replace(/^http/, 'ws') + withLang;
}

// ── fetch-Wrapper ───────────────────────────────────────────────────────────

/**
 * Exakt `fetchFn(path, init)` (Cookie-Auth, relative Pfade über SSR-/Vite-Proxy).
 * In Load-Funktionen das load-eigene `fetch` als drittes Argument übergeben.
 */
export function apiFetch(
  path: string,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  return fetchFn(path, init);
}
