import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbUser } from '../services/users.js';

// Request-scoped Zuschauer-Kontext.
//
// Zweck: services/media.ts muss beim Bauen einer geschützten Medien-URL wissen,
// FÜR WEN sie signiert wird. Den Viewer durch ~25 Aufrufstellen (Feeds, Suche,
// Playlists, Analytics, Notifications …) zu reichen wäre invasiv und würde beim
// nächsten neuen Aufrufer wieder vergessen.
//
// SICHERHEITSREGEL — fail-closed: Außerhalb eines Requests (Hintergrund-Jobs wie
// Runner-Complete, Notification-Erzeugung, Maintenance-Watchdog) liefert
// currentViewer() null. Dann wird NICHT signiert; das ergibt ein sichtbar
// kaputtes Bild statt eines Leaks. Genau diese Richtung ist gewollt.

interface RequestContext {
  viewer: DbUser | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Im Fastify-onRequest-Hook: Kontext für die restliche Request-Kette öffnen. */
export function enterViewerContext(viewer: DbUser | null): void {
  storage.enterWith({ viewer });
}

/** Für Stellen, die bewusst OHNE Zuschauer laufen sollen (RSS, oEmbed, AP). */
export function runWithoutViewer<T>(fn: () => T): T {
  return storage.run({ viewer: null }, fn);
}

export function currentViewer(): DbUser | null {
  return storage.getStore()?.viewer ?? null;
}
