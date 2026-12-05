/**
 * Widerruf LAUFENDER Live-Wiedergaben.
 *
 * MediaMTX fragt den Auth-Hook nur beim AUFBAU einer Wiedergabe-Session: WHEP
 * und MoQ schon immer, HLS seit MediaMTX 1.18 einmal je Session statt je
 * Segment. Wer danach aus dem Kreis fliegt, ein neues Stream-Passwort nicht
 * kennt oder gesperrt wird, schaute ohne Gegenmaßnahme einfach weiter — die
 * Prüfung im Hook greift erst beim nächsten Verbindungsaufbau.
 *
 * Gegenmaßnahme in zwei Teilen:
 *  1. Der Auth-Hook merkt sich zu jeder Session eines GESCHÜTZTEN Streams, wer
 *     sie mit welchem Ticket geöffnet hat (`rememberLiveReader`). Die `id` im
 *     Hook-Payload ist dieselbe Session-ID, unter der die Control-API die
 *     Session listet und trennt.
 *  2. Ändert sich der Zugriff, prüft `revokeLiveReaders` jeden Leser des Pfads
 *     gegen die AKTUELLE Regel und trennt nur, wer nicht mehr darf — oder wessen
 *     Identität unbekannt ist (Session von vor dem Umstellen auf „geschützt",
 *     abgelaufener Merker, Valkey kurz weg).
 *
 * Bewusst NICHT pauschal alle Leser trennen: Ein getrennter WHEP-Player merkt
 * es erst nach ~8 s (gemessen — MediaMTX schließt ohne DTLS-Abschied, der
 * Browser meldet nur „disconnected"). Ein Kreis-Mitglied zu entfernen kostete
 * sonst JEDEN berechtigten Zuschauer einen sichtbaren Aussetzer.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { liveStreams } from '../db/schema.js';
import { sha256hex } from '../lib/crypto.js';
import { isKickable, kickConnection, listPathReaders } from '../lib/mediamtx.js';
import { rkey } from '../lib/redisKeys.js';
import { RESTREAM_VIEWER } from '../lib/restreamBridge.js';
import { findChannelById } from './channels.js';
import { accessForTicketHolder, invalidateLiveAccessCache, isLiveProtected } from './liveAccess.js';

/** So lange gilt ein Merker. Danach zählt die Session als „unbekannt". */
const READER_TTL_SECONDS = 24 * 60 * 60;
const MEMORY_LIMIT = 20_000;

interface ReaderInfo {
  /** Kanal-Handle = MediaMTX-Pfad */
  h: string;
  /** Zuschauer-ID aus dem Ticket (ANON_VIEWER bei Passwort-Freischaltung) */
  v: string;
  /** Fingerabdruck der Ticket-Epoche (Passwort-Hash) beim Öffnen */
  e: string;
}

let redis: Redis | null = null;
// Fallback ohne Valkey (Tests, Ausfall). Mehrere Server-Instanzen teilen ihn
// nicht — dort zählen fremde Sessions dann als „unbekannt" und werden im
// Zweifel getrennt. Lieber ein Neuverbinden zu viel als ein Widerruf, der
// nicht greift.
const memory = new Map<string, { info: ReaderInfo; expires: number }>();

export function setLiveReaderStore(client: Redis | null): void {
  redis = client;
}

function readerKey(sessionId: string): string {
  return rkey(`live:reader:${sessionId}`);
}

/** Fingerabdruck des Passwort-Hashes — in Valkey soll nicht der Hash selbst liegen. */
export function ticketEpochOf(stream: { passwordHash: string | null }): string {
  return sha256hex(`live-epoch:${stream.passwordHash ?? ''}`).slice(0, 16);
}

function redisReady(): Redis | null {
  return redis && redis.status === 'ready' ? redis : null;
}

/** Vom Auth-Hook: Session `sessionId` gehört Zuschauer `viewerId`. */
export async function rememberLiveReader(
  sessionId: string,
  handle: string,
  viewerId: string,
  epoch: string,
): Promise<void> {
  const info: ReaderInfo = { h: handle, v: viewerId, e: epoch };
  const client = redisReady();
  if (client) {
    try {
      await client.set(readerKey(sessionId), JSON.stringify(info), 'EX', READER_TTL_SECONDS);
      return;
    } catch {
      // Valkey weg → Fallback
    }
  }
  if (memory.size >= MEMORY_LIMIT) {
    const now = Date.now();
    for (const [k, entry] of memory) if (entry.expires < now) memory.delete(k);
    if (memory.size >= MEMORY_LIMIT) {
      const oldest = memory.keys().next().value;
      if (oldest !== undefined) memory.delete(oldest);
    }
  }
  memory.set(sessionId, { info, expires: Date.now() + READER_TTL_SECONDS * 1000 });
}

async function lookupReader(sessionId: string): Promise<ReaderInfo | null> {
  const client = redisReady();
  if (client) {
    try {
      const raw = await client.get(readerKey(sessionId));
      if (raw) return JSON.parse(raw) as ReaderInfo;
    } catch {
      // Fallback unten
    }
  }
  const entry = memory.get(sessionId);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.info;
}

/**
 * Alle Leser eines laufenden Streams gegen die aktuelle Zugriffsregel prüfen
 * und die Unberechtigten trennen. Gibt die Zahl der getrennten Sessions
 * zurück. Best effort: Ist MediaMTX nicht erreichbar, passiert nichts (die
 * Prüfung im Hook greift dann beim nächsten Verbindungsaufbau).
 *
 * Lädt Kanal und Stream selbst frisch — Aufrufer haben gerade geschrieben.
 */
export async function revokeLiveReaders(
  channelId: string,
  log?: FastifyBaseLogger,
): Promise<number> {
  // Der 15-s-Entscheidungs-Cache des Hooks muss zuerst weg: Getrennte Player
  // verbinden sofort neu, und ein gecachtes „erlaubt" ließe sie wieder rein.
  invalidateLiveAccessCache();
  const channel = await findChannelById(channelId);
  if (!channel) return 0;
  const stream = await db
    .select()
    .from(liveStreams)
    .where(eq(liveStreams.channelId, channelId))
    .get();
  if (!stream || stream.status !== 'live') return 0;
  // Offener Stream eines nicht gesperrten Kanals: Jeder darf, nichts zu tun.
  const protectedNow = isLiveProtected(stream, channel);
  if (!protectedNow && channel.bannedAt === null) return 0;

  const readers = await listPathReaders(channel.handle);
  if (!readers) return 0;
  const epoch = ticketEpochOf(stream);
  let kicked = 0;
  for (const reader of readers) {
    if (!isKickable(reader.type)) continue;
    let allowed = false;
    if (channel.bannedAt === null) {
      const info = await lookupReader(reader.id);
      allowed =
        info !== null &&
        info.h === channel.handle &&
        // Ton-Brücke fürs Multistreaming: kein Zuschauer, gehört dem Kanal
        (info.v === RESTREAM_VIEWER ||
          (info.e === epoch && (await accessForTicketHolder(info.v, stream, channel))));
    }
    if (!allowed && (await kickConnection(reader.type, reader.id))) kicked++;
  }
  if (kicked > 0) {
    log?.info({ channel: channel.handle, kicked }, 'Live-Zugriff widerrufen: Zuschauer getrennt');
  }
  return kicked;
}

/**
 * Für Änderungen, die nicht an EINEM Kanal hängen (Konto gesperrt/gelöscht):
 * alle laufenden Streams durchgehen. Offene Streams fallen in
 * `revokeLiveReaders` sofort heraus, es kostet also nur die geschützten.
 */
export async function revokeLiveReadersEverywhere(log?: FastifyBaseLogger): Promise<number> {
  const live = await db
    .select({ channelId: liveStreams.channelId })
    .from(liveStreams)
    .where(eq(liveStreams.status, 'live'))
    .all();
  let kicked = 0;
  for (const { channelId } of live) kicked += await revokeLiveReaders(channelId, log);
  return kicked;
}

/** Fire-and-forget-Variante für Service-Aufrufer: Fehler landen nur im Log. */
export function scheduleLiveRevocation(channelId: string, log?: FastifyBaseLogger): void {
  void revokeLiveReaders(channelId, log).catch((err: unknown) =>
    log?.warn({ err, channelId }, 'Live-Widerruf fehlgeschlagen'),
  );
}

/** Nur für Tests. */
export function resetLiveReaderMemory(): void {
  memory.clear();
}
