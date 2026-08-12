import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

// Wiedergabe-Ticket für GESCHÜTZTE Livestreams.
//
// Warum es das braucht: Die Live-Wiedergabe läuft DIREKT gegen MediaMTX
// (WHEP/HLS) — unser Server sieht diese Anfragen nie. Der einzige Riegel ist
// MediaMTXs Auth-Hook, der jede Lese-Anfrage an
// `/internal/mediamtx/auth/:secret` schickt. Damit dort überhaupt ein Zuschauer
// erkennbar ist, hängt der Player dieses Ticket als
// `Authorization: Bearer <ticket>` an JEDE Anfrage (hls.js-xhrSetup bzw. der
// WHEP-POST); MediaMTX reicht es im Feld `token` weiter.
//
// WIE beim Medien-Token gilt: das Ticket trägt IDENTITÄT, nicht ERLAUBNIS.
// `authorizeRead` prüft die Berechtigung danach weiterhin live gegen die DB —
// sonst sähe ein aus dem Kreis entfernter Zuschauer bis zum Ablauf weiter zu.
//
// Ausnahme ist der Passwort-Modus: dort gibt es keinen Nutzer, gegen den man
// nachprüfen könnte. Deshalb fließt der Passwort-Hash in die Signatur ein —
// ein geändertes Passwort entwertet damit ALLE ausgegebenen Tickets sofort.

const KEY = createHmac('sha256', env.APP_SECRET).update('meshtube:live-ticket:v1').digest();

const VERSION = '1';

/** Gäste, die per Stream-Passwort freigeschaltet haben, tragen keine User-ID. */
export const ANON_VIEWER = '-';

// 2 h Gültigkeit auf ein 1-h-Raster gerundet. Das Raster hält das Ticket über
// einen Stream hinweg STABIL — sonst bekäme hls.js bei jedem 5-s-Statuspoll ein
// neues Ticket und MediaMTX müsste die Auth-Entscheidung ständig neu treffen.
const WINDOW_SECONDS = 3600;

export function currentTicketExp(now = Date.now()): number {
  return (Math.floor(now / 1000 / WINDOW_SECONDS) + 2) * WINDOW_SECONDS;
}

function macMessage(path: string, viewerId: string, exp: number, secretEpoch: string): string {
  // Der PFAD steckt bewusst nur in der Signatur: ein Ticket für Kanal A darf
  // Kanal B nicht öffnen, verlängert die URL aber nicht.
  return ['mt-live-v1', path, viewerId, String(exp), secretEpoch].join('\n');
}

function sign(message: string): string {
  return createHmac('sha256', KEY).update(message).digest('base64url').slice(0, 22);
}

/**
 * Ticket ausstellen. `secretEpoch` ist der Passwort-Hash des Streams (leer,
 * wenn keiner gesetzt ist) — er wandert nur in die Signatur und macht
 * Passwortwechsel zum Widerruf.
 */
export function signLiveTicket(
  path: string,
  viewerId: string,
  secretEpoch: string,
  now = Date.now(),
): string {
  const exp = currentTicketExp(now);
  const sig = sign(macMessage(path, viewerId, exp, secretEpoch));
  return [VERSION, exp.toString(36), viewerId, sig].join('.');
}

export interface VerifiedLiveTicket {
  /** ANON_VIEWER, wenn per Passwort freigeschaltet wurde */
  viewerId: string;
  exp: number;
}

/**
 * Prüft Format, Ablauf und Signatur gegen genau diesen Pfad. Gibt nur zurück,
 * WER fragt — die Berechtigung prüft der Aufrufer anschließend weiter.
 */
export function verifyLiveTicket(
  ticket: string,
  path: string,
  secretEpoch: string,
  now = Date.now(),
): VerifiedLiveTicket | null {
  const parts = ticket.split('.');
  if (parts.length !== 4) return null;
  const [version, expRaw, viewerId, sig] = parts as [string, string, string, string];
  if (version !== VERSION || !viewerId || !sig) return null;

  const exp = Number.parseInt(expRaw, 36);
  if (!Number.isFinite(exp) || exp * 1000 <= now) return null;

  const expected = sign(macMessage(path, viewerId, exp, secretEpoch));
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { viewerId, exp };
}
