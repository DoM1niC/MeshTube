import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

// Medien-Token für die separate Medien-Domain.
//
// Warum es das gibt: Das Session-Cookie ist host-only für die Haupt-Domain und
// erreicht media.example.org nie; die native App hat gar kein Cookie. Der
// /media-Wächter sähe dort immer einen Gast. Der Token wird deshalb an die URL
// gehängt und funktioniert überall — <img>, poster, <track>, hls.js, natives
// HLS auf iOS und die Player und Bild-Lader der nativen App.
//
// WICHTIG — der Token trägt IDENTITÄT, nicht ERLAUBNIS:
// Er sagt nur "das fragt Nutzer X". Ob X das Video sehen darf, prüft der
// Wächter bei JEDEM Request weiterhin live gegen die DB. Damit bleibt der
// Widerruf erhalten (Kanal auf privat, aus dem Kreis entfernt, Konto gesperrt)
// — ein Token, der die Erlaubnis selbst enthielte, wäre bis zum Ablauf blind.

const KEY = createHmac('sha256', env.APP_SECRET).update('meshtube:media-token:v1').digest();

const VERSION = '1';
/** 'm' = Medien (Thumbs, Preview, Untertitel, HLS). 'o' (Original) wird NIE ausgegeben. */
export type MediaTokenScope = 'm';

// Gültigkeit 6–12 h, auf ein 6-h-Raster gerundet. Das Raster ist kein Detail,
// sondern Voraussetzung: Nur so sind die URLs pro (Nutzer, Video, Fenster)
// stabil und damit browser-cachebar. Ohne Rundung lüde ein Feed mit 40 Karten
// bei jedem Seitenaufbau 40 Bilder neu — Traffic-Bumerang.
const WINDOW_SECONDS = 6 * 3600;

export function currentMediaExp(now = Date.now()): number {
  return (Math.floor(now / 1000 / WINDOW_SECONDS) + 2) * WINDOW_SECONDS;
}

function macMessage(
  videoId: string,
  scope: MediaTokenScope,
  userId: string,
  exp: number,
  mediaEpoch: number,
): string {
  // videoId steckt bewusst NUR in der Signatur (nicht im Token) — hält ihn kurz
  // und bindet ihn implizit an genau diesen Pfad.
  return ['mt-media-v1', videoId, scope, userId, String(exp), String(mediaEpoch)].join('\n');
}

function sign(message: string): string {
  // Auf 128 bit gekürzt — reicht für eine kurzlebige Capability und hält die URL kurz.
  return createHmac('sha256', KEY).update(message).digest('base64url').slice(0, 22);
}

export function signMediaToken(
  userId: string,
  videoId: string,
  scope: MediaTokenScope,
  mediaEpoch: number,
  now = Date.now(),
): string {
  const exp = currentMediaExp(now);
  const sig = sign(macMessage(videoId, scope, userId, exp, mediaEpoch));
  return [VERSION, exp.toString(36), scope, userId, sig].join('.');
}

export interface VerifiedMediaToken {
  userId: string;
  scope: MediaTokenScope;
  exp: number;
  mediaEpoch: number;
}

/**
 * Prüft Format, Ablauf und Signatur. Gibt die im Token genannte userId zurück —
 * der Aufrufer MUSS danach noch die aktuelle Berechtigung dieses Nutzers prüfen.
 * `mediaEpoch` kommt aus dem Nutzerdatensatz (Widerruf aller Token per UPDATE).
 */
export function verifyMediaToken(
  token: string,
  videoId: string,
  mediaEpoch: number,
  now = Date.now(),
): VerifiedMediaToken | null {
  const parts = token.split('.');
  if (parts.length !== 5) return null;
  const [version, expRaw, scope, userId, sig] = parts as [string, string, string, string, string];
  if (version !== VERSION || scope !== 'm' || !userId || !sig) return null;

  const exp = Number.parseInt(expRaw, 36);
  if (!Number.isFinite(exp) || exp * 1000 <= now) return null;

  const expected = sign(macMessage(videoId, scope, userId, exp, mediaEpoch));
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { userId, scope, exp, mediaEpoch };
}

/** Token aus einer rohen Request-URL ziehen (für /media gibt es kein Zod-Query-Schema). */
export function mediaTokenFromUrl(url: string): string | null {
  const q = url.indexOf('?');
  if (q < 0) return null;
  const value = new URLSearchParams(url.slice(q + 1)).get('t');
  return value && value.length <= 200 ? value : null;
}
