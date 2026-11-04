// Ton-Brücke fürs Multistreaming: Opus → AAC für RTMP-Ziele.
//
// MediaMTX leitet per `forward` ohne Umkodierung weiter. Wer aus dem Browser
// oder der App sendet (WHIP/MoQ), hat Opus-Ton — RTMP-Plattformen (Twitch,
// YouTube, Kick, Facebook) nehmen nur AAC. Für genau diesen Fall startet
// MediaMTX selbst ein ffmpeg (`runOnInit` einer internen Pfad-Konfiguration
// `_restream/<handle>`): Es liest den Stream über RTSP auf Loopback, KOPIERT
// das Video und wandelt nur den Ton nach AAC, schreibt das Ergebnis in den
// internen Pfad, und dessen `forward` bedient die RTMP-Ziele. Hat die Quelle
// schon AAC (OBS), gibt es keine Brücke — die Ziele hängen direkt am Kanal.
//
// Gemessen gegen MediaMTX (Nov. 2026): WHIP H.264+Opus → intern H.264+AAC →
// RTMP-Ziel H.264+AAC; Löschen der Konfiguration beendet ffmpeg, der Kanal
// läuft unberührt weiter.
//
// ffmpeg meldet sich mit einem eigenen Zugang am Auth-Hook an (Lesen des
// Kanals, Schreiben des internen Pfads). Das Passwort leitet der Server je
// Kanal aus APP_SECRET ab — es steht nur in der MediaMTX-Konfiguration, die
// ausschließlich über die interne Control-API erreichbar ist.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

export const BRIDGE_PREFIX = '_restream/';
export const RESTREAM_USER = 'mt-restream';
/** Kennung im Widerrufs-Merker: Diese Session ist die Ton-Brücke, kein Zuschauer. */
export const RESTREAM_VIEWER = '__restream';

const KEY = createHmac('sha256', env.APP_SECRET).update('meshtube:restream-bridge:v1').digest();

export function bridgePath(handle: string): string {
  return `${BRIDGE_PREFIX}${handle}`;
}

/** Handle zu einem internen Pfad (`_restream/<handle>`), sonst null. */
export function handleOfBridgePath(path: string): string | null {
  return path.startsWith(BRIDGE_PREFIX) && path.length > BRIDGE_PREFIX.length
    ? path.slice(BRIDGE_PREFIX.length)
    : null;
}

export function restreamPassword(handle: string): string {
  return createHmac('sha256', KEY).update(handle).digest('hex').slice(0, 40);
}

export function isRestreamPassword(handle: string, password: string | undefined): boolean {
  if (!password) return false;
  const expected = Buffer.from(restreamPassword(handle));
  const given = Buffer.from(password);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Braucht dieses Ziel AAC? RTMP(S) ja; WHIP nimmt Opus, SRT/MoQ tragen es ebenfalls. */
export function destinationNeedsAac(url: string): boolean {
  return /^rtmps?:\/\//i.test(url);
}

/**
 * Muss der Ton der Quelle für RTMP-Ziele umgewandelt werden? null = unbekannt
 * (Stream läuft nicht oder MediaMTX kennt die Spuren noch nicht). Umgewandelt
 * wird NUR bei Opus ohne AAC — AAC wird nie ein zweites Mal kodiert.
 */
export function audioNeedsConversion(codecs: string[] | null): boolean | null {
  if (codecs === null) return null;
  const hasOpus = codecs.some((c) => /opus/i.test(c));
  const hasAac = codecs.some((c) => /mpeg-?4 ?audio|aac/i.test(c));
  return hasOpus && !hasAac;
}

/**
 * ffmpeg-Befehl der Brücke. MediaMTX führt ihn OHNE Shell aus (eigene
 * Argument-Zerlegung), deshalb keine Anführungszeichen und keine Leerzeichen in
 * den Argumenten. `$RTSP_PORT` setzt MediaMTX selbst ein (gemessen) — der
 * Befehl trifft so immer die EIGENE Instanz, auch wenn auf demselben Host eine
 * zweite MediaMTX den Standardport 8554 belegt (fr1: Meet). RTSP muss dafür
 * auf Loopback lauschen (`rtspAddress: 127.0.0.1:<port>`).
 */
export function bridgeCommand(handle: string): string {
  const at = (path: string) =>
    `rtsp://${RESTREAM_USER}:${restreamPassword(handle)}@127.0.0.1:$RTSP_PORT/${path}`;
  return [
    'ffmpeg -hide_banner -nostdin -loglevel error -rtsp_transport tcp',
    `-i ${at(handle)}`,
    // Erste Videospur KOPIEREN (falls vorhanden), nur den Ton nach AAC
    '-map 0:v:0? -map 0:a:0 -c:v copy -c:a aac -b:a 160k -ar 48000 -ac 2',
    `-f rtsp -rtsp_transport tcp ${at(bridgePath(handle))}`,
  ].join(' ');
}
