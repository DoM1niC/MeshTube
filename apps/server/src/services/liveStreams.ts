import { and, eq, isNull } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ChannelAudience,
  InstanceSettings,
  LiveAccess,
  PublicLiveStream,
  StudioLiveStream,
  UpdateLiveStreamRequest,
  VideoChannelRef,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, liveStreams } from '../db/schema.js';
import { publishChatEvent } from '../lib/chatBroadcast.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import {
  getPath,
  kickPublisher,
  listActivePaths,
  pathIngestProtocol,
  pathReady,
  type IngestProtocol,
} from '../lib/mediamtx.js';
import { captureThumbnail, deleteThumbnail, liveThumbnailPath } from '../lib/liveThumbnail.js';
import { clearProbe } from '../lib/liveProbe.js';
import { markChannelLive, setLiveChannels } from '../lib/liveState.js';
import { assertChannelEditor, findChannelByHandle, findChannelById } from './channels.js';
import { channelViewableSql, type Viewer } from './channelAccess.js';
import { acceptedLiveCollaborators } from './liveCollaborators.js';
import {
  cachedTicketAccess,
  invalidateLiveAccessCache,
  isLiveEmbeddable,
  isLiveProtected,
  issueLiveTicket,
  readLiveTicket,
  resolveLiveAccess,
  setLiveStreamPassword,
  type LiveLockReason,
} from './liveAccess.js';
import { publisherAuth, type PublisherAuth } from './livePublishers.js';
import { countViewers } from './liveViewers.js';
import { mediaUrl } from './media.js';
import { getSettings } from './settings.js';
import type { DbChannel } from './channels.js';
import { findUserById, type DbUser } from './users.js';

export type DbLiveStream = typeof liveStreams.$inferSelect;

// MediaMTX-Pfad eines Kanals = sein Handle (öffentlich, stabil; der geheime
// Stream-Key steckt NIE im Pfad, sondern nur in den Publish-Credentials).
export function streamPath(channel: DbChannel): string {
  return channel.handle;
}

// Darf dieser Nutzer streamen? Admins immer; sonst je nach Instanz-Berechtigung.
export function canUserLivestream(user: DbUser, settings: InstanceSettings): boolean {
  if (user.bannedAt !== null) return false;
  if (user.role === 'admin') return true;
  if (settings.livestreamPermission === 'all') return true;
  return user.canLivestream;
}

export async function findStreamByChannelId(channelId: string): Promise<DbLiveStream | undefined> {
  return db.select().from(liveStreams).where(eq(liveStreams.channelId, channelId)).get();
}

// Stream-Konfiguration eines Kanals holen oder (leer) anlegen.
export async function ensureStream(channelId: string): Promise<DbLiveStream> {
  const existing = await findStreamByChannelId(channelId);
  if (existing) return existing;
  const row: typeof liveStreams.$inferInsert = {
    id: uuidv7(),
    channelId,
    createdAt: Date.now(),
  };
  await db.insert(liveStreams).values(row).onConflictDoNothing();
  return (await findStreamByChannelId(channelId))!;
}

// Neuen Ingest-Key erzeugen (Klartext nur einmal zurückgegeben, DB speichert Hash).
export async function rotateStreamKey(user: DbUser, channelId: string): Promise<string> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  await ensureStream(channel.id);
  const key = `mts_${randomToken()}`;
  await db
    .update(liveStreams)
    .set({ streamKeyHash: sha256hex(key) })
    .where(eq(liveStreams.channelId, channel.id));
  return key;
}

export async function updateLiveStream(
  user: DbUser,
  channelId: string,
  patch: UpdateLiveStreamRequest,
): Promise<DbLiveStream> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  await ensureStream(channel.id);
  const stream = await ensureStream(channel.id);
  const fields: Partial<typeof liveStreams.$inferInsert> = {};
  if (patch.title !== undefined) fields.title = patch.title;
  if (patch.description !== undefined) fields.description = patch.description;
  if (patch.category !== undefined) fields.category = patch.category;
  if (patch.recordVod !== undefined) fields.recordVod = patch.recordVod;
  if (patch.access !== undefined) fields.access = patch.access;
  if (patch.clearChatOnEnd !== undefined) fields.clearChatOnEnd = patch.clearChatOnEnd;
  if (patch.hlsFallback !== undefined) fields.hlsFallback = patch.hlsFallback;
  if (patch.anonymousChat !== undefined) fields.anonymousChat = patch.anonymousChat;
  if (patch.tags !== undefined) {
    const normalized = [
      ...new Set(
        patch.tags
          .map((t) => t.trim().toLowerCase().replace(/^#+/, ''))
          .filter((t) => t.length > 0 && t.length <= 30),
      ),
    ].slice(0, 10);
    fields.tags = JSON.stringify(normalized);
  }
  // VOR dem Schreiben prüfen: 'password' ohne hinterlegtes Passwort sperrt den
  // Stream für alle aus, ohne dass ihn jemand aufschließen könnte. Erst
  // schreiben und dann werfen würde genau diesen Zustand hinterlassen.
  const nextAccess = patch.access ?? (stream.access as LiveAccess);
  const nextHasPassword =
    patch.password !== undefined ? patch.password !== null : stream.passwordHash !== null;
  if (nextAccess === 'password' && !nextHasPassword) {
    throw new ApiError(
      400,
      'PASSWORD_REQUIRED',
      'Für den Passwortschutz muss ein Passwort gesetzt sein.',
    );
  }

  if (Object.keys(fields).length > 0) {
    await db.update(liveStreams).set(fields).where(eq(liveStreams.channelId, channel.id));
  }
  // Passwort separat: `undefined` heißt „unverändert", `null` heißt „löschen".
  // Ein Moduswechsel allein lässt das Passwort bewusst stehen — sonst wäre ein
  // versehentliches Umschalten auf „registriert" und zurück ein Datenverlust.
  if (patch.password !== undefined) {
    await setLiveStreamPassword(stream.id, patch.password);
  }
  // Ein neuer Modus (oder ein neues Passwort) muss laufende Wiedergaben
  // erreichen: MediaMTX fragt den Hook nur beim Verbindungsaufbau. Der Widerruf
  // prüft jede offene Session nach und trennt, wer nicht mehr darf.
  if (patch.access !== undefined || patch.password !== undefined) {
    invalidateLiveAccessCache();
    const { scheduleLiveRevocation } = await import('./liveRevocation.js');
    scheduleLiveRevocation(channel.id);
  }
  // Offene Chats sofort umstellen: Gäste bekommen das Namensfeld bzw. verlieren
  // es, ohne neu zu laden. Abgewiesen wird ohnehin serverseitig bei JEDER
  // Gast-Nachricht — das Ereignis ist nur die Anzeige.
  if (patch.anonymousChat !== undefined && patch.anonymousChat !== stream.anonymousChat) {
    publishChatEvent(stream.id, { type: 'settings', anonymousChat: patch.anonymousChat });
  }

  return (await findStreamByChannelId(channel.id))!;
}

function parseTags(raw: string): string[] {
  try {
    const arr: unknown = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as string[]) : [];
  } catch {
    return [];
  }
}

// ── Auth-Hook-Logik ────────────────────────────────────────────────────────

export interface PublishAuthResult {
  allowed: boolean;
  channel?: DbChannel;
  /** Stream-Key (OBS, externe Encoder) oder Ticket (Studio im Browser, App) */
  via?: PublisherAuth;
}

/**
 * Autorisiert einen Publish-Versuch (Auth-Hook, action=publish). Prüft:
 * Livestreaming aktiv, Kanal existiert + nicht gesperrt, Owner darf streamen,
 * und Key/Ticket stimmt. `ticketChannelId` kommt aus einem Valkey-Publish-Ticket
 * (Browser-WHIP), `password` ist der Klartext-Stream-Key (OBS/RTMP, WHIP-Basic).
 */
export async function authorizePublish(
  path: string,
  creds: { password?: string; ticketChannelId?: string | null },
): Promise<PublishAuthResult> {
  const settings = await getSettings();
  if (!settings.livestreamingEnabled) return { allowed: false };
  const channel = await findChannelByHandle(path);
  if (!channel || channel.bannedAt !== null) return { allowed: false };
  const owner = await findUserById(channel.userId);
  if (!owner || !canUserLivestream(owner, settings)) return { allowed: false };
  const stream = await findStreamByChannelId(channel.id);
  if (!stream) return { allowed: false };

  // Kurzlebiges Ticket (Browser-Publishing aus dem Studio)
  if (creds.ticketChannelId && creds.ticketChannelId === channel.id) {
    return { allowed: true, channel, via: 'ticket' };
  }
  // Persistenter Stream-Key (OBS/RTMP, externe WHIP/MoQ-Clients)
  if (
    creds.password &&
    stream.streamKeyHash &&
    sha256hex(creds.password) === stream.streamKeyHash
  ) {
    return { allowed: true, channel, via: 'key' };
  }
  return { allowed: false };
}

/**
 * Lese-Zugriff (action=read/playback), also die eigentliche Wiedergabe.
 *
 * Offene Streams bleiben ohne Ticket abrufbar — sonst könnte kein externer
 * Player (VLC, ffmpeg, eingebettete Instanz) einen öffentlichen Stream mehr
 * abspielen. Nur GESCHÜTZTE Streams verlangen ein gültiges Wiedergabe-Ticket,
 * das der Player als `Authorization: Bearer …` mitschickt und MediaMTX hier im
 * Feld `token` weiterreicht.
 */
export interface ReadAuthResult {
  allowed: boolean;
  /**
   * Bei geschützten Streams: wer mit welchem Ticket-Stand liest. Der Hook merkt
   * es sich zur Session, damit ein späterer Widerruf genau diese Session
   * nachprüfen kann (services/liveRevocation.ts).
   */
  reader: { viewerId: string; epoch: string } | null;
}

export async function authorizeRead(path: string, ticket?: string | null): Promise<ReadAuthResult> {
  const denied: ReadAuthResult = { allowed: false, reader: null };
  const settings = await getSettings();
  if (!settings.livestreamingEnabled) return denied;
  const channel = await findChannelByHandle(path);
  if (!channel || channel.bannedAt !== null) return denied;
  const stream = await findStreamByChannelId(channel.id);
  if (!stream) return denied;

  if (!isLiveProtected(stream, channel)) return { allowed: true, reader: null };
  if (!ticket) return denied;

  const viewerId = readLiveTicket(ticket, stream, channel);
  if (!viewerId) return denied;
  if (!(await cachedTicketAccess(viewerId, stream, channel))) return denied;
  const { ticketEpochOf } = await import('./liveRevocation.js');
  return { allowed: true, reader: { viewerId, epoch: ticketEpochOf(stream) } };
}

// ── Live/Offline-Übergänge ──────────────────────────────────────────────────

/**
 * So lange darf der Publisher weg sein, bevor der Stream als beendet gilt.
 *
 * Ein Netzwechsel am Handy (WLAN → Mobilfunk), ein Wackler der Leitung oder
 * OBS' automatisches Neuverbinden trennen den Publisher für Sekunden. Ohne
 * Frist war das ein Streamende mit allem, was dazugehört: VOD aus dem halben
 * Stream, Chat geleert (falls eingestellt), Standbild weg — und beim
 * Wiederkommen ein ZWEITER Stream. Die App heilt Netzwechsel inzwischen per
 * ICE-Restart ganz ohne Abbruch; die Frist fängt alles andere ab.
 */
export const LIVE_RECONNECT_GRACE_MS = 30_000;

/**
 * Setzt den Live-Status eines Kanals (aus Hook oder Reconciler).
 *
 * `live=false` beendet NICHT sofort, sondern startet die Gnadenfrist
 * (`offlineSince`). Kommt der Publisher binnen LIVE_RECONNECT_GRACE_MS zurück,
 * läuft derselbe Stream weiter (gleiches startedAt, keine neue Benachrichtigung).
 * Erst danach endet er — mit `endedAt` = Zeitpunkt des Abbruchs.
 *
 * `protocol` ist das, womit gerade gesendet wird. Der Reconciler kennt es aus
 * der Pfadliste, der Hook-Weg fragt es nach (siehe `setStreamLiveByHandle`) —
 * es entscheidet mit, ob Zuschauer eine HLS-URL bekommen.
 */
export async function setStreamLive(
  channel: DbChannel,
  live: boolean,
  log?: FastifyBaseLogger,
  protocol?: IngestProtocol | null,
): Promise<void> {
  const stream = await ensureStream(channel.id);
  if (live && stream.status === 'live') {
    // Publisher ist während der Gnadenfrist zurück: weiter wie bisher
    if (stream.offlineSince !== null) {
      const result = await db
        .update(liveStreams)
        .set({ offlineSince: null, ...(protocol ? { ingestProtocol: protocol } : {}) })
        .where(and(eq(liveStreams.channelId, channel.id), eq(liveStreams.status, 'live')));
      if (result.rowsAffected > 0) {
        log?.info({ channel: channel.handle }, 'Stream fortgesetzt (Publisher wieder da)');
      }
    }
    return;
  }
  if (live && stream.status !== 'live') {
    // atomar: nur der erste Aufrufer (Hook ODER Reconciler) gewinnt den Übergang
    const result = await db
      .update(liveStreams)
      .set({
        status: 'live',
        startedAt: Date.now(),
        endedAt: null,
        offlineSince: null,
        ingestProtocol: protocol ?? null,
      })
      .where(and(eq(liveStreams.channelId, channel.id), eq(liveStreams.status, 'offline')));
    if (result.rowsAffected === 0) return;
    markChannelLive(channel.id, true);
    log?.info({ channel: channel.handle }, 'Stream ist live');
    // Erstes Standbild so früh wie möglich greifen (der Reconciler käme erst
    // nach bis zu 15 s): sofort versuchen, bei Fehlschlag kurz gestaffelt
    // nachfassen — der Encoder liefert oft erst nach Sekunden einen Keyframe.
    void (async () => {
      for (const delayMs of [0, 5_000, 10_000]) {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        if (await captureThumbnail(channel.handle, channel.id, { force: true })) return;
      }
    })().catch(() => {});
    // Abonnenten benachrichtigen (Glocke + Push), mit Cooldown gegen Flackern
    const { notifyFollowersOfLive } = await import('./notifications.js');
    void notifyFollowersOfLive(channel.id, stream.title || channel.name).catch((err) =>
      log?.warn({ err, channel: channel.handle }, 'Live-Benachrichtigung fehlgeschlagen'),
    );
    return;
  }
  if (!live && stream.status === 'live' && stream.offlineSince === null) {
    const result = await db
      .update(liveStreams)
      .set({ offlineSince: Date.now() })
      .where(
        and(
          eq(liveStreams.channelId, channel.id),
          eq(liveStreams.status, 'live'),
          isNull(liveStreams.offlineSince),
        ),
      );
    if (result.rowsAffected === 0) return;
    log?.info(
      { channel: channel.handle, graceMs: LIVE_RECONNECT_GRACE_MS },
      'Publisher weg — Stream wartet auf Wiederverbindung',
    );
    // Prompt beenden, falls niemand zurückkommt. Der 15-s-Reconciler ist der
    // Backstop (Neustart des Servers, mehrere Instanzen).
    const timer = setTimeout(() => {
      void finishStreamIfGone(channel.id, log).catch(() => {});
    }, LIVE_RECONNECT_GRACE_MS + 500);
    timer.unref?.();
  }
}

/**
 * Beendet einen Stream, dessen Gnadenfrist abgelaufen ist — sofern der
 * Publisher wirklich nicht zurück ist. Die Control-API hat das letzte Wort:
 * Ein verpasster runOnAvailable-Hook darf keinen laufenden Stream beenden.
 */
export async function finishStreamIfGone(
  channelId: string,
  log?: FastifyBaseLogger,
  now = Date.now(),
): Promise<void> {
  const stream = await findStreamByChannelId(channelId);
  if (!stream || stream.status !== 'live' || stream.offlineSince === null) return;
  if (now - stream.offlineSince < LIVE_RECONNECT_GRACE_MS) return;
  const channel = await findChannelById(channelId);
  if (!channel) return;
  const path = await getPath(channel.handle);
  if (path && pathReady(path) && channel.bannedAt === null) {
    await setStreamLive(channel, true, log, pathIngestProtocol(path));
    return;
  }
  await endStream(channel, log, stream.offlineSince);
}

/**
 * Stream SOFORT beenden: Status offline, Chat ggf. leeren, VOD anstoßen.
 * `endedAt` ist der Zeitpunkt, an dem der Publisher wirklich weg war (bei
 * abgelaufener Gnadenfrist liegt er 30 s zurück).
 */
export async function endStream(
  channel: DbChannel,
  log?: FastifyBaseLogger,
  endedAt = Date.now(),
): Promise<void> {
  const stream = await ensureStream(channel.id);
  if (stream.status !== 'live') return;
  // atomar: verhindert doppelte VOD-Erstellung bei Race Hook/Reconciler
  const result = await db
    .update(liveStreams)
    .set({ status: 'offline', endedAt, offlineSince: null, ingestProtocol: null })
    .where(and(eq(liveStreams.channelId, channel.id), eq(liveStreams.status, 'live')));
  if (result.rowsAffected === 0) return;
  markChannelLive(channel.id, false);
  void deleteThumbnail(channel.id).catch(() => {});
  clearProbe(channel.handle);
  // Messverlauf verwerfen: Er beschreibt eine Sendung, die vorbei ist —
  // beim nächsten Stream wäre er nur eine irreführende Vorgeschichte.
  void import('./liveHealth.js').then(({ clearLiveHealth }) => clearLiveHealth(channel.id));
  // Ton-Brücke (Multistreaming) abbauen, RTMP-Ziele bis zum nächsten Start zurückhalten
  void import('./liveRestream.js')
    .then(({ syncRestream }) => syncRestream(channel.id, log))
    .catch(() => {});
  log?.info({ channel: channel.handle }, 'Stream beendet');
  // Live-Chat leeren, wenn der Streamer das eingestellt hat. Bewusst als
  // eigener Zustand (cleared_at) statt als Löschung: das Chat-Replay des VODs
  // lebt von genau diesen Nachrichten und darf nicht mit verschwinden.
  if (stream.clearChatOnEnd) {
    const { clearMessagesForNewSession } = await import('./chat.js');
    void clearMessagesForNewSession(stream.id)
      .then(() => publishChatEvent(stream.id, { type: 'cleared' }))
      .catch((err) =>
        log?.warn({ err, channel: channel.handle }, 'Chat-Leeren nach Streamende fehlgeschlagen'),
      );
  }
  // Aufnahme als VOD sichern (best effort, blockiert das Offline-Setzen nie).
  // Ein Stream mit Unterbrechungen besteht aus mehreren Aufnahme-Segmenten
  // (eines je Verbindung) — createVodFromRecording fügt alle seit startedAt
  // zusammen.
  if (stream.recordVod) {
    const { createVodFromRecording } = await import('./liveRecordings.js');
    void createVodFromRecording(channel, stream, log).catch((err) =>
      log?.warn({ err, channel: channel.handle }, 'VOD-Erstellung fehlgeschlagen'),
    );
  }
}

/**
 * `protocol` MUSS der Aufrufer mitbringen — hier darf NICHTS nachgeschlagen
 * werden. Diese Funktion hängt im Publish-Auth-Hook: MediaMTX wartet auf die
 * Antwort, bevor es den Stream annimmt, und gibt nach wenigen Sekunden auf.
 * Ein Aufruf an die Control-API an dieser Stelle kostete bei unerreichbarer
 * API vier Sekunden Timeout und ließ damit JEDEN Publish-Versuch scheitern
 * („context deadline exceeded", OBS: „Verbindung fehlgeschlagen").
 *
 * Der Auth-Hook kennt das Protokoll ohnehin aus dem Payload; der
 * runOnAvailable-Hook kennt es nicht — dort bleibt es offen und der
 * 15-s-Reconciler trägt es nach.
 */
export async function setStreamLiveByHandle(
  handle: string,
  live: boolean,
  log?: FastifyBaseLogger,
  protocol?: IngestProtocol | null,
): Promise<void> {
  const channel = await findChannelByHandle(handle);
  if (!channel) return;
  await setStreamLive(channel, live, log, protocol ?? null);
}

/**
 * runOnUnavailable: Der Publisher ist weg. Was das heißt, sagt `reason`
 * (`MTX_UNAVAILABLE_REASON` aus dem eigenen MediaMTX-Fork; ältere MediaMTX
 * schicken nichts — dann wie bisher die Gnadenfrist):
 *
 * - `unpublished` + Stream-Key: Der Encoder hat sich ABGEMELDET (OBS
 *   „Streaming beenden") → sofort Ende statt 30 s „kurz unterbrochen".
 *   Mit Ticket (eigene Clients) nicht: Die melden sich auch beim
 *   Neuverbinden ab (siehe services/livePublishers.ts).
 * - `replaced`: Ein neuer Publisher hat den Pfad übernommen — kein Abbruch.
 *   Ohne das konnte der Hook NACH dem `ready` des neuen ankommen und den
 *   laufenden Stream 30 s als unterbrochen zeigen.
 * - sonst (Abbruch, Zeitüberschreitung, MediaMTX-Neustart): Gnadenfrist.
 */
export async function streamUnavailableByHandle(
  handle: string,
  info: { reason?: string; sourceId?: string },
  log?: FastifyBaseLogger,
): Promise<void> {
  const channel = await findChannelByHandle(handle);
  if (!channel) return;
  if (info.reason === 'replaced') return;
  if (
    info.reason === 'unpublished' &&
    info.sourceId &&
    (await publisherAuth(info.sourceId)) === 'key'
  ) {
    // OBS gestoppt und sofort wieder gestartet, der Hook kam erst danach an:
    // Abgemeldet hat sich nur die alte Sitzung, der neue Stream läuft.
    const path = await getPath(channel.handle);
    if (path && pathReady(path) && path.source && path.source.id !== info.sourceId) return;
    log?.info({ channel: channel.handle }, 'Publisher hat den Stream beendet');
    await endStream(channel, log);
    return;
  }
  await setStreamLive(channel, false, log);
}

/**
 * Gleicht die DB-Live-Zustände mit MediaMTX ab (Backstop, falls
 * runOnReady/NotReady-Hooks fehlen). Nur wenn die Control-API erreichbar ist —
 * sonst bleiben die Zustände unangetastet (kein fälschliches Offline-Schalten).
 */
export async function reconcileLiveStreams(log?: FastifyBaseLogger): Promise<void> {
  const settings = await getSettings();
  if (!settings.livestreamingEnabled) return;
  const paths = await listActivePaths();
  if (paths === null) return; // MediaMTX nicht erreichbar

  // Handle → womit dort gerade gesendet wird (null, wenn MediaMTX es nicht sagt)
  const readyProtocols = new Map<string, IngestProtocol | null>(
    paths.filter((p) => pathReady(p)).map((p) => [p.name, pathIngestProtocol(p)]),
  );

  // Aktuell als live markierte Streams, deren Pfad nicht mehr sendet → offline.
  // Läuft der Stream weiter, wird das Ingest-Protokoll nachgezogen: der
  // runOnAvailable-Hook kann es verpasst haben (Control-API kurz weg), und ein
  // Reconnect mit anderem Protokoll darf die HLS-Entscheidung nicht einfrieren.
  const liveRows = await db
    .select({ stream: liveStreams, channel: channels })
    .from(liveStreams)
    .innerJoin(channels, eq(liveStreams.channelId, channels.id))
    .where(eq(liveStreams.status, 'live'))
    .all();
  for (const { stream, channel } of liveRows) {
    if (!readyProtocols.has(channel.handle)) {
      // Startet die Gnadenfrist (falls der Hook sie verpasst hat) bzw. beendet
      // den Stream, wenn sie abgelaufen ist.
      if (stream.offlineSince === null) await setStreamLive(channel, false, log);
      else await finishStreamIfGone(channel.id, log);
      continue;
    }
    const protocol = readyProtocols.get(channel.handle) ?? null;
    if (protocol !== null && protocol !== stream.ingestProtocol) {
      await db
        .update(liveStreams)
        .set({ ingestProtocol: protocol })
        .where(eq(liveStreams.channelId, channel.id));
    }
  }

  // Sendende Pfade, deren Kanal noch nicht als live markiert ist → live;
  // außerdem periodisch ein Vorschaubild greifen (throttled in captureThumbnail).
  const liveHandles = new Map<string, string>();
  for (const [handle, protocol] of readyProtocols) {
    const channel = await findChannelByHandle(handle);
    if (channel && channel.bannedAt === null) {
      await setStreamLive(channel, true, log, protocol);
      liveHandles.set(channel.id, handle);
      void captureThumbnail(handle, channel.id).catch(() => {});
    }
  }

  // Ingest-Messpunkt je laufendem Stream. Bewusst hier und nicht als eigener
  // Job: Der Reconciler hat den Takt (15 s) und die Kanalliste ohnehin schon.
  const { sampleLiveHealth } = await import('./liveHealth.js');
  await sampleLiveHealth(liveHandles).catch((err) =>
    log?.warn({ err }, 'Ingest-Messung fehlgeschlagen'),
  );

  // Multistreaming: MediaMTX hält per API angelegte Pfad-Konfigurationen nur
  // im Speicher — nach einem Neustart dort fehlte jede Weiterleitung.
  const { reconcileRestreams } = await import('./liveRestream.js');
  await reconcileRestreams(log).catch((err) =>
    log?.warn({ err }, 'Multistreaming-Abgleich fehlgeschlagen'),
  );

  // Live-Cache autoritativ aus der DB neu aufbauen (füllt ihn auch nach Neustart)
  const currentlyLive = await db
    .select({ channelId: liveStreams.channelId })
    .from(liveStreams)
    .where(eq(liveStreams.status, 'live'))
    .all();
  setLiveChannels(currentlyLive.map((r) => r.channelId));
}

// ── Öffentliche Ansichten ────────────────────────────────────────────────────

function playbackUrls(
  handle: string,
  settings: InstanceSettings,
): { whepUrl: string | null; hlsUrl: string | null; moqUrl: string | null } {
  const whipBase = settings.mediamtxWhipUrl.trim().replace(/\/+$/, '');
  const hlsBase = settings.mediamtxHlsUrl.trim().replace(/\/+$/, '');
  const moqBase = settings.mediamtxMoqUrl.trim().replace(/\/+$/, '');
  return {
    whepUrl: whipBase ? `${whipBase}/${handle}/whep` : null,
    hlsUrl: hlsBase ? `${hlsBase}/${handle}/index.m3u8` : null,
    // WebTransport-Endpunkt für den integrierten MoQ-Player (nicht die
    // MediaMTX-Browserseite); Fingerprint leitet der Client daraus ab.
    moqUrl: moqBase ? `${moqBase}/${handle}/moq` : null,
  };
}

/**
 * Darf dieser Stream eine HLS-URL an Zuschauer ausliefern?
 *
 * Wer per WHIP sendet, hat sich für Sub-Sekunden-Latenz entschieden. Ein
 * stiller Absturz auf HLS wäre dort kein Fallback, sondern ein anderer Stream:
 * 5–10 s hinterher, Chat und Reaktionen zeitversetzt. Also gibt es HLS bei
 * WebRTC-Ingest nur, wenn der Streamer es im Live-Dashboard ausdrücklich
 * erlaubt — für Zuschauer, deren Browser WHEP nicht kann.
 *
 * Bei RTMP/SRT/RTSP liegt die Latenz ohnehin im Sekundenbereich, dort ist HLS
 * immer dabei. Unbekanntes Protokoll (Control-API gerade weg, Altbestand) zählt
 * bewusst als „nicht WebRTC" — lieber ein Fallback zu viel als ein Zuschauer,
 * der ohne Not gar kein Bild bekommt.
 */
export function hlsAllowedFor(stream: DbLiveStream): boolean {
  if (stream.hlsFallback) return true;
  // MoQ-Ingest hat dasselbe Ziel wie WHIP: Latenz unter einer Sekunde
  return stream.ingestProtocol !== 'webrtc' && stream.ingestProtocol !== 'moq';
}

/** Ergebnis der Zugriffsprüfung, wie es die Routen an den Serializer reichen. */
export interface LiveViewGrant {
  allowed: boolean;
  reason: LiveLockReason | null;
  /** Ticket für die MediaMTX-Anfragen; null bei offenen Streams */
  ticket: string | null;
}

export function toPublicLiveStream(
  stream: DbLiveStream,
  channel: DbChannel,
  viewers: number,
  settings: InstanceSettings,
  grant: LiveViewGrant = { allowed: true, reason: null, ticket: null },
  collaborators: VideoChannelRef[] = [],
): PublicLiveStream {
  const live = stream.status === 'live';
  // Gesperrt ⇒ keine Wiedergabe-URLs und kein Vorschaubild. Die Wiedergabe
  // läuft direkt gegen MediaMTX; eine hlsUrl im Body wäre bereits der Zugang.
  const urls =
    live && grant.allowed
      ? playbackUrls(channel.handle, settings)
      : { whepUrl: null, hlsUrl: null, moqUrl: null };
  return {
    id: stream.id,
    status: stream.status,
    title: stream.title || channel.name,
    description: stream.description,
    category: stream.category,
    tags: parseTags(stream.tags),
    viewers,
    startedAt: stream.startedAt,
    thumbnailUrl: live && grant.allowed ? mediaUrl(liveThumbnailPath(channel.id)) : null,
    channel: {
      id: channel.id,
      handle: channel.handle,
      name: channel.name,
      avatarUrl: mediaUrl(channel.avatarPath),
    },
    collaborators,
    whepUrl: urls.whepUrl,
    // HLS nur, wenn der Ingest es zulässt (siehe hlsAllowedFor) — sonst bleibt
    // es bei WHEP/MoQ, und der Player zeigt lieber einen Fehler als ein Bild,
    // das dem Chat um zehn Sekunden hinterherläuft.
    hlsUrl: hlsAllowedFor(stream) ? urls.hlsUrl : null,
    moqUrl: urls.moqUrl,
    playbackToken: grant.allowed ? grant.ticket : null,
    access: stream.access as LiveAccess,
    // Publisher kurz weg, Stream wartet auf Wiederverbindung (Gnadenfrist)
    reconnecting: live && stream.offlineSince !== null,
    locked: !grant.allowed,
    lockReason: grant.reason,
    embeddable: isLiveEmbeddable(stream, channel),
  };
}

/**
 * Zugriff eines Zuschauers auf einen Stream klären und – bei Erfolg – gleich
 * das Wiedergabe-Ticket ausstellen. `ticket` ist ein bereits vorhandenes
 * (z. B. per Passwort erworbenes) Ticket aus der Anfrage.
 */
export async function grantLiveView(
  stream: DbLiveStream,
  channel: DbChannel,
  viewer: Viewer,
  ticket?: string | null,
): Promise<LiveViewGrant> {
  const byIdentity = await resolveLiveAccess(stream, channel, viewer);
  if (byIdentity.allowed) {
    return {
      allowed: true,
      reason: null,
      ticket: isLiveProtected(stream, channel) ? issueLiveTicket(stream, channel, viewer) : null,
    };
  }
  // Kein Zugang über die Identität — vielleicht über ein mitgeschicktes Ticket
  // (Passwort-Freischaltung überlebt so auch einen Seiten-Neuaufbau).
  if (ticket) {
    const viewerId = readLiveTicket(ticket, stream, channel);
    if (viewerId && (await cachedTicketAccess(viewerId, stream, channel))) {
      return { allowed: true, reason: null, ticket };
    }
  }
  return { allowed: false, reason: byIdentity.reason, ticket: null };
}

// Default-Ports aus Anzeige-URLs entfernen (rtmp://host:1935 → rtmp://host) —
// Encoder ergänzen sie selbst, und die Zugangsdaten lesen sich sauberer.
// IPv6-Hosts ([::1]) bleiben unangetastet korrekt (Klammern-Alternative).
function stripDefaultPort(url: string): string {
  return url
    .replace(/^(rtmp:\/\/(?:\[[^\]]+\]|[^/:]+)):1935(?=$|\/)/i, '$1')
    .replace(/^(rtmps:\/\/(?:\[[^\]]+\]|[^/:]+)):443(?=$|\/)/i, '$1')
    .replace(/^(https:\/\/(?:\[[^\]]+\]|[^/:]+)):443(?=$|\/)/i, '$1')
    .replace(/^(http:\/\/(?:\[[^\]]+\]|[^/:]+)):80(?=$|\/)/i, '$1');
}

export function toStudioLiveStream(
  stream: DbLiveStream,
  channel: DbChannel,
  viewers: number,
  settings: InstanceSettings,
  canStream: boolean,
): StudioLiveStream {
  const handle = channel.handle;
  const whipBase = settings.mediamtxWhipUrl.trim().replace(/\/+$/, '');
  const hlsBase = settings.mediamtxHlsUrl.trim().replace(/\/+$/, '');
  const moqBase = settings.mediamtxMoqUrl.trim().replace(/\/+$/, '');
  return {
    id: stream.id,
    channelId: channel.id,
    status: stream.status,
    title: stream.title,
    description: stream.description,
    category: stream.category,
    tags: parseTags(stream.tags),
    recordVod: stream.recordVod,
    hasKey: stream.streamKeyHash !== null,
    canStream,
    viewers,
    startedAt: stream.startedAt,
    access: stream.access as LiveAccess,
    hasPassword: stream.passwordHash !== null,
    channelAudience: channel.audience as ChannelAudience,
    clearChatOnEnd: stream.clearChatOnEnd,
    hlsFallback: stream.hlsFallback,
    anonymousChat: stream.anonymousChat,
    reconnecting: stream.status === 'live' && stream.offlineSince !== null,
    // Womit gerade gesendet wird — die UI erklärt damit, ob der Schalter
    // überhaupt etwas bewirkt (bei RTMP gibt es HLS ohnehin).
    ingestProtocol: stream.ingestProtocol as IngestProtocol | null,
    ingest: {
      rtmpUrl: stripDefaultPort(settings.mediamtxRtmpUrl.trim()),
      streamPath: handle,
      whipUrl: whipBase ? stripDefaultPort(`${whipBase}/${handle}/whip`) : '',
      whepUrl: whipBase ? stripDefaultPort(`${whipBase}/${handle}/whep`) : '',
      hlsUrl: hlsBase ? stripDefaultPort(`${hlsBase}/${handle}/index.m3u8`) : '',
      // MoQ: Publish-Seite von MediaMTX selbst (HTTPS Pflicht); das Zusehen
      // läuft integriert im LivePlayer (PublicLiveStream.moqUrl).
      moqUrl: moqBase ? stripDefaultPort(`${moqBase}/${handle}/publish`) : '',
      moqReadUrl: moqBase ? stripDefaultPort(`${moqBase}/${handle}`) : '',
    },
  };
}

// Kanal + Stream über den Handle laden (Watch-Seite /live/[handle]).
export async function findStreamWithChannel(
  handle: string,
): Promise<{ stream: DbLiveStream; channel: DbChannel } | null> {
  const channel = await findChannelByHandle(handle);
  if (!channel) return null;
  const stream = await ensureStream(channel.id);
  return { stream, channel };
}

// Aktuelle Zuschauerzahl eines Streams (0, wenn offline/nicht erreichbar).
export async function streamViewers(channel: DbChannel, stream: DbLiveStream): Promise<number> {
  if (stream.status !== 'live') return 0;
  return countViewers(streamPath(channel));
}

// Alle gerade laufenden Streams (Home-Live-Sektion). Gesperrte Kanäle
// ausgeschlossen — und Kanäle, die `viewer` wegen channels.audience gar nicht
// sehen darf: sonst tauchten private/nur-registrierte/Kreis-Kanäle samt
// Vorschaubild und hlsUrl im anonymen Live-Feed auf.
export async function listLiveStreams(viewer: Viewer): Promise<PublicLiveStream[]> {
  const settings = await getSettings();
  const rows = await db
    .select({ stream: liveStreams, channel: channels })
    .from(liveStreams)
    .innerJoin(channels, eq(liveStreams.channelId, channels.id))
    .where(and(eq(liveStreams.status, 'live'), channelViewableSql(viewer)))
    .all();
  const result: PublicLiveStream[] = [];
  for (const { stream, channel } of rows) {
    if (channel.bannedAt !== null) continue;
    const grant = await grantLiveView(stream, channel, viewer);
    // Passwortgeschützte Streams bleiben SICHTBAR (ohne Bild und ohne
    // Wiedergabe-URL) — das Passwort wird außerhalb geteilt, gefunden werden
    // muss der Stream trotzdem. „Nur registriert"/„Kreis" richten sich dagegen
    // an einen geschlossenen Kreis und verschwinden für alle anderen ganz.
    if (!grant.allowed && grant.reason !== 'password') continue;
    const viewers = await countViewers(channel.handle);
    result.push(
      toPublicLiveStream(
        stream,
        channel,
        viewers,
        settings,
        grant,
        await acceptedLiveCollaborators(stream.id),
      ),
    );
  }
  return result;
}

// Admin: laufenden Stream zwangsweise beenden (MediaMTX-Publisher kicken +
// SOFORT offline — eine Gnadenfrist wäre hier ein Wiedereinstieg für genau den
// Publisher, der gerade rausgeworfen wurde).
export async function killStream(channel: DbChannel, log?: FastifyBaseLogger): Promise<void> {
  await kickPublisher(streamPath(channel)).catch(() => {});
  await endStream(channel, log);
}

/**
 * Der Streamer beendet selbst („Stream beenden" im Studio bzw. in der App).
 * Ohne diesen Aufruf hielte die Gnadenfrist den Stream nach dem Auflegen noch
 * 30 s „live" — die Zuschauer sähen „Verbindung wird wiederhergestellt" statt
 * „Stream beendet", und das VOD käme eine halbe Minute später.
 */
export async function endStreamByEditor(
  user: DbUser,
  channelId: string,
  log?: FastifyBaseLogger,
): Promise<DbLiveStream> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  await kickPublisher(streamPath(channel)).catch(() => {});
  await endStream(channel, log);
  return ensureStream(channel.id);
}
