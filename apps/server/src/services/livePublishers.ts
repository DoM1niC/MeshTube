import type { Redis } from 'ioredis';
import { rkey } from '../lib/redisKeys.js';

/**
 * Womit sendet eine Publisher-Session — mit dem Stream-Key (OBS und andere
 * externe Encoder) oder mit einem Ticket (unsere eigenen Clients: Studio im
 * Browser, Android-App)?
 *
 * Das entscheidet, ob ein SAUBERES Ende den Stream sofort beendet. MediaMTX
 * (eigener Fork) meldet es in `runOnUnavailable` als `unpublished`: RTMP
 * FCUnpublish/deleteStream, RTSP TEARDOWN, WHIP DELETE. Bei OBS heißt das
 * „Streaming beenden" — ohne diese Unterscheidung sahen die Zuschauer danach
 * 30 s „Der Stream ist kurz unterbrochen". Unsere eigenen Clients schicken das
 * WHIP-DELETE aber auch beim NEUVERBINDEN (alte Sitzung abmelden, neue
 * aufbauen); für sie bleibt es bei der Gnadenfrist. Ihr bewusstes Ende melden
 * sie ohnehin selbst (`POST /live/studio/:channelId/end`).
 *
 * Gemerkt wird unter der Session-ID, die MediaMTX dem Auth-Hook als `id` und
 * `runOnUnavailable` als `MTX_SOURCE_ID` gibt.
 */
export type PublisherAuth = 'key' | 'ticket';

/** Länger als jeder Stream; ohne Eintrag gilt die Gnadenfrist (sicherer Weg). */
const TTL_SECONDS = 3 * 24 * 60 * 60;
const MEMORY_LIMIT = 2000;

let redis: Redis | null = null;
// Fallback ohne Valkey (Tests, Ausfall) — nur diese Instanz kennt ihn.
const memory = new Map<string, { via: PublisherAuth; expires: number }>();

export function setLivePublisherStore(client: Redis | null): void {
  redis = client;
}

function redisReady(): Redis | null {
  return redis && redis.status === 'ready' ? redis : null;
}

function publisherKey(sessionId: string): string {
  return rkey(`live:publisher:${sessionId}`);
}

/** Vom Auth-Hook nach einem erlaubten Publish. */
export async function rememberPublisher(sessionId: string, via: PublisherAuth): Promise<void> {
  const client = redisReady();
  if (client) {
    try {
      await client.set(publisherKey(sessionId), via, 'EX', TTL_SECONDS);
      return;
    } catch {
      // Valkey weg → Fallback
    }
  }
  if (memory.size >= MEMORY_LIMIT) {
    const now = Date.now();
    for (const [k, entry] of memory) if (entry.expires < now) memory.delete(k);
    const oldest = memory.size >= MEMORY_LIMIT ? memory.keys().next().value : undefined;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(sessionId, { via, expires: Date.now() + TTL_SECONDS * 1000 });
}

/** null = unbekannt (älterer Server-Stand, Neustart ohne Valkey). */
export async function publisherAuth(sessionId: string): Promise<PublisherAuth | null> {
  const client = redisReady();
  if (client) {
    try {
      const value = await client.get(publisherKey(sessionId));
      if (value === 'key' || value === 'ticket') return value;
    } catch {
      // Fallback unten
    }
  }
  const entry = memory.get(sessionId);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.via;
}
