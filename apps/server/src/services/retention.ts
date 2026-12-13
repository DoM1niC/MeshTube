// Aufbewahrung: Tabellen, die sonst unbegrenzt wachsen. Läuft stündlich im
// Wartungs-Worker (Job 'retention', plugins/queue.ts) — nicht im Minuten-Takt,
// und in Portionen: libsql hält bei jeder Anweisung den ganzen Server an, ein
// einzelnes DELETE über Millionen Zeilen stünde sekundenlang im Weg.
//
// Gelöscht wird über Primärschlüssel (erst Portion auswählen, dann löschen) —
// kein `rowid`, damit es mit PostgreSQL (Phase 9) unverändert läuft.
import type { FastifyBaseLogger } from 'fastify';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  chatGuests,
  chatRestrictions,
  feedImpressions,
  notifications,
  playlistItems,
  remoteComments,
  remoteVideoReactions,
  remoteVideos,
  sessions,
  watchParties,
} from '../db/schema.js';
import { cleanupExpiredApiTokens } from './apiTokens.js';
import { cleanupExpiredHandoffCodes } from './handoffCodes.js';
import { IMPRESSION_TTL_MS, pruneImpressions } from './feedMemory.js';
import { pruneSearchIndex } from './search.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Gelesene Benachrichtigungen verschwinden nach dieser Zeit (ungelesene bleiben). */
export const READ_NOTIFICATION_TTL_MS = 90 * DAY_MS;
/** Föderierte Videos sind ein Metadaten-Zwischenspeicher — danach dürfen sie gehen … */
export const REMOTE_VIDEO_TTL_MS = 90 * DAY_MS;
/**
 * … aber nie die neuesten je fremdem Kanal: Der Abgleich (refreshAllRemoteVideos,
 * alle 30 min) holt die neuesten 30 nach. Bei einem Kanal, der selten postet,
 * sind die schnell älter als 90 Tage — gelöscht und eine halbe Stunde später
 * wieder angelegt, immer im Kreis.
 */
export const REMOTE_VIDEOS_KEPT_PER_ACTOR = 50;
/**
 * Gäste im Livechat ohne Besuch seit so langer Zeit verschwinden — samt
 * gehashter Netzadresse. Ihre Nachrichten bleiben (der Name steht an jeder
 * Nachricht selbst); wer eine aktive Sperre hat, bleibt, sonst höbe das
 * Aufräumen den Bann auf.
 */
export const CHAT_GUEST_TTL_MS = 30 * DAY_MS;
const BATCH = 1000;

/** Zwischen zwei Portionen kommen andere Anfragen dran. */
const breathe = () => new Promise((resolve) => setImmediate(resolve));

export interface RetentionResult {
  sessions: number;
  impressionUsers: number;
  notifications: number;
  remoteVideos: number;
  searchIndex: number;
  chatGuests: number;
  handoffCodes: number;
  failedVideos: number;
}

export async function runRetention(
  log?: FastifyBaseLogger,
  now = Date.now(),
): Promise<RetentionResult> {
  const result: RetentionResult = {
    sessions: 0,
    impressionUsers: 0,
    notifications: 0,
    remoteVideos: 0,
    searchIndex: 0,
    chatGuests: 0,
    handoffCodes: 0,
    failedVideos: 0,
  };
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      log?.warn({ err }, `Aufbewahrung: ${name} fehlgeschlagen`);
    }
  };

  // Abgelaufene Sitzungen — validateSession filtert sie nur, gelöscht wurden sie nie
  await step('Sitzungen', async () => {
    result.sessions = (await db.delete(sessions).where(lt(sessions.expiresAt, now))).rowsAffected;
  });
  // Abgelaufene API-Token (nach Karenzzeit) — die Funktion gab es, nur rief sie niemand
  await step('API-Token', () => cleanupExpiredApiTokens(now));
  // Einmal-Codes der App-Übergabe (60 s gültig) — nicht eingelöste blieben sonst liegen
  await step('Übergabe-Codes', async () => {
    result.handoffCodes = await cleanupExpiredHandoffCodes(now);
  });
  // Impressionen: der Feed räumt sie nur beim EIGENEN Aufruf ab — bei Konten,
  // die nicht mehr kommen, blieben sie für immer
  await step('Impressionen', async () => {
    const cutoff = now - IMPRESSION_TTL_MS;
    for (;;) {
      const users = await db
        .selectDistinct({ userId: feedImpressions.userId })
        .from(feedImpressions)
        .where(lt(feedImpressions.lastServedAt, cutoff))
        .limit(100)
        .all();
      if (users.length === 0) break;
      for (const { userId } of users) await pruneImpressions(userId, now);
      result.impressionUsers += users.length;
      await breathe();
    }
  });
  // Gelesene Benachrichtigungen nach 90 Tagen (pro neuem Video eine Zeile je Abonnent)
  await step('Benachrichtigungen', async () => {
    const cutoff = now - READ_NOTIFICATION_TTL_MS;
    for (;;) {
      const rows = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(lt(notifications.createdAt, cutoff), isNotNull(notifications.readAt)))
        .limit(BATCH)
        .all();
      if (rows.length === 0) break;
      const ids = rows.map((r) => r.id);
      await db.delete(notifications).where(inArray(notifications.id, ids));
      result.notifications += ids.length;
      await breathe();
    }
  });
  // Endgültig gescheiterte Videos/Shorts nach zwei Tagen (Importe merken sich die Quelle)
  await step('Fehlgeschlagene Videos', async () => {
    const { purgeFailedVideos } = await import('./failedVideos.js');
    result.failedVideos = await purgeFailedVideos(now);
  });
  await step('Föderierte Videos', async () => {
    result.remoteVideos = await cleanupOldRemoteVideos(now);
  });
  // Suchindex: Kaskaden (Kanal, Konto, Entwürfe) löschen Videos, ohne ihren
  // Index-Eintrag mitzunehmen
  await step('Suchindex', async () => {
    result.searchIndex = await pruneSearchIndex();
  });
  await step('Chat-Gäste', async () => {
    const cutoff = now - CHAT_GUEST_TTL_MS;
    for (;;) {
      const rows = await db
        .select({ id: chatGuests.id })
        .from(chatGuests)
        .where(
          and(
            lt(chatGuests.lastSeenAt, cutoff),
            // nur AKTIVE Sperren halten ihn — ein längst abgelaufener Timeout
            // nicht (die Zeile geht per Kaskade mit)
            notExists(
              db
                .select({ id: chatRestrictions.id })
                .from(chatRestrictions)
                .where(
                  and(
                    eq(chatRestrictions.guestId, chatGuests.id),
                    or(isNull(chatRestrictions.expiresAt), gt(chatRestrictions.expiresAt, now)),
                  ),
                ),
            ),
          ),
        )
        .limit(BATCH)
        .all();
      if (rows.length === 0) break;
      const ids = rows.map((r) => r.id);
      await db.delete(chatGuests).where(inArray(chatGuests.id, ids));
      result.chatGuests += ids.length;
      await breathe();
    }
  });
  return result;
}

/**
 * Föderierte Videos nach 90 Tagen entfernen — außer
 * - sie gehören zu den neuesten {@link REMOTE_VIDEOS_KEPT_PER_ACTOR} ihres Kanals,
 * - oder ein lokaler Nutzer hat etwas damit angefangen (Playlist bzw. „Später
 *   ansehen", Like/Dislike, eigener Kommentar, laufende Watch Party).
 * Was ein Nutzer gesammelt hat, soll nicht still verschwinden. Kommen wieder
 * Aktivitäten dazu, legt die Föderation das Video neu an.
 */
export async function cleanupOldRemoteVideos(now = Date.now()): Promise<number> {
  const cutoff = now - REMOTE_VIDEO_TTL_MS;
  const newestOfActor = sql`${remoteVideos.id} IN (
    SELECT newest.id FROM ${remoteVideos} AS newest
    WHERE newest.remote_actor_id = ${remoteVideos.remoteActorId}
    ORDER BY newest.published_at DESC
    LIMIT ${REMOTE_VIDEOS_KEPT_PER_ACTOR}
  )`;
  const candidates = and(
    // erst vor 90 Tagen VERÖFFENTLICHT und bei uns ANGELEGT (ein frisch
    // abonnierter Kanal bringt alte Videos mit — die sind neu für uns)
    lt(remoteVideos.createdAt, cutoff),
    or(isNull(remoteVideos.publishedAt), lt(remoteVideos.publishedAt, cutoff)),
    sql`NOT ${newestOfActor}`,
    notExists(
      db
        .select({ one: sql`1` })
        .from(playlistItems)
        .where(and(eq(playlistItems.kind, 'remote'), eq(playlistItems.videoId, remoteVideos.id))),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(remoteVideoReactions)
        .where(eq(remoteVideoReactions.remoteVideoId, remoteVideos.id)),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(remoteComments)
        .where(
          and(eq(remoteComments.remoteVideoId, remoteVideos.id), isNotNull(remoteComments.userId)),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(watchParties)
        .where(
          and(eq(watchParties.videoKind, 'remote'), eq(watchParties.videoId, remoteVideos.id)),
        ),
    ),
  );
  let deleted = 0;
  for (;;) {
    const rows = await db
      .select({ id: remoteVideos.id })
      .from(remoteVideos)
      .where(candidates)
      .orderBy(desc(remoteVideos.createdAt))
      .limit(BATCH)
      .all();
    if (rows.length === 0) break;
    await db.delete(remoteVideos).where(
      inArray(
        remoteVideos.id,
        rows.map((r) => r.id),
      ),
    );
    deleted += rows.length;
    if (rows.length < BATCH) break;
    await breathe();
  }
  return deleted;
}
