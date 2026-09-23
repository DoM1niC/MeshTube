import { AsyncLocalStorage } from 'node:async_hooks';
import type { ResolvedApiToken } from '../services/apiTokens.js';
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
//
// WARUM ZWEI SCHRITTE (openViewerContext + setViewer):
// enterWith() bindet den Store an den GERADE laufenden Async-Kontext. Steht der
// Aufruf in einem async-Hook NACH einem `await`, hängt der Store an dem
// Kind-Kontext, der mit der Fortsetzung des Hooks entstanden ist — Fastifys
// eigene Fortsetzung (Route-Handler, Serializer) läuft dagegen in dem Kontext,
// der VOR dem Hook aktiv war, und sieht ihn deshalb NIE. Genau daraus entstand
// der Produktionsfehler: currentViewer() war im Handler immer null, also blieb
// jede geschützte Medien-URL unsigniert und lief auf der Medien-Domain in 404.
//
// Lösung: Der Store wird in einem SYNCHRONEN Hook geöffnet (vor jedem await —
// dort ist der laufende Kontext noch der des Requests selbst, und weil
// enterWith den Kontext nicht zurücksetzt, erbt die restliche Kette ihn). Der
// Zuschauer wird danach per Referenz in dieses Objekt geschrieben, statt ein
// zweites enterWith zu versuchen.

interface RequestContext {
  viewer: DbUser | null;
  /**
   * Gesetzt, wenn dieser Request mit einem API-Token statt einer Session kam.
   * Liegt hier und nicht nur an `req`, damit die Kanal-Prüfung
   * (`assertChannelEditor`) sie sieht, ohne dass 40 Aufrufstellen ein weiteres
   * Argument durchreichen müssten — vergisst es eine, wäre die Einschränkung
   * genau dort wirkungslos.
   */
  apiToken: ResolvedApiToken | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Erster (SYNCHRONER) onRequest-Hook: leeren Store für DIESEN Request öffnen.
 * Muss vor dem ersten `await` der Request-Kette laufen — siehe oben.
 *
 * Jeder Request bekommt ein FRISCHES Objekt. Das ist der Grund, warum das
 * nicht zwischen Requests lecken kann: enterWith setzt den Kontext am
 * Request-Ende zwar nicht zurück, aber ein hängengebliebener Store eines
 * Vorgängers (Keep-Alive teilt sich den Socket-Kontext) wird sofort ersetzt.
 */
export function openViewerContext(): void {
  storage.enterWith({ viewer: null, apiToken: null });
}

/**
 * Zweiter (asynchroner) onRequest-Hook, NACH validateSession(): Zuschauer in
 * den bereits geöffneten Store schreiben — Mutation per Referenz, kein zweites
 * enterWith (das hinge wieder am falschen Kontext).
 *
 * Ohne offenen Store passiert NICHTS. setViewer() legt also nie einen Store an
 * und kann damit auch keinen für einen fremden Request befüllen.
 */
export function setViewer(viewer: DbUser | null): void {
  const store = storage.getStore();
  if (store) store.viewer = viewer;
}

/** Für Stellen, die bewusst OHNE Zuschauer laufen sollen (RSS, oEmbed, AP). */
export function runWithoutViewer<T>(fn: () => T): T {
  return storage.run({ viewer: null, apiToken: null }, fn);
}

/**
 * Für Stellen AUSSERHALB eines Requests, die bewusst für einen bestimmten
 * Nutzer serialisieren — z. B. der Cast-WebSocket, der den Zustand des
 * Fernsehers für jedes steuernde Handy mit DESSEN Rechten aufbereitet
 * (geschützte Vorschaubilder werden dann für genau diesen Nutzer signiert).
 */
export function runWithViewer<T>(viewer: DbUser | null, fn: () => T): T {
  return storage.run({ viewer, apiToken: null }, fn);
}

export function currentViewer(): DbUser | null {
  return storage.getStore()?.viewer ?? null;
}

export function setApiToken(token: ResolvedApiToken | null): void {
  const store = storage.getStore();
  if (store) store.apiToken = token;
}

/** null = normale Session (volle Rechte des Nutzers) bzw. Hintergrund-Job. */
export function currentApiToken(): ResolvedApiToken | null {
  return storage.getStore()?.apiToken ?? null;
}
