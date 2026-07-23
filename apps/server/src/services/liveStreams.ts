import { and, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import type {
  InstanceSettings,
  PublicLiveStream,
  StudioLiveStream,
  UpdateLiveStreamRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, liveStreams } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import { getViewerCount, kickPublisher, listActivePaths } from '../lib/mediamtx.js';
import { captureThumbnail, deleteThumbnail, liveThumbnailPath } from '../lib/liveThumbnail.js';
import { markChannelLive, setLiveChannels } from '../lib/liveState.js';
import { assertChannelEditor, findChannelByHandle, findChannelById } from './channels.js';
import { channelViewableSql, type Viewer } from './channelAccess.js';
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
  const fields: Partial<typeof liveStreams.$inferInsert> = {};
  if (patch.title !== undefined) fields.title = patch.title;
  if (patch.description !== undefined) fields.description = patch.description;
  if (patch.category !== undefined) fields.category = patch.category;
  if (patch.recordVod !== undefined) fields.recordVod = patch.recordVod;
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
  if (Object.keys(fields).length > 0) {
    await db.update(liveStreams).set(fields).where(eq(liveStreams.channelId, channel.id));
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
    return { allowed: true, channel };
  }
  // Persistenter Stream-Key (OBS/RTMP, externe WHIP/MoQ-Clients)
  if (
    creds.password &&
    stream.streamKeyHash &&
    sha256hex(creds.password) === stream.streamKeyHash
  ) {
    return { allowed: true, channel };
  }
  return { allowed: false };
}

// Lese-Zugriff (action=read/playback): öffentliche Streams, solange aktiviert
// und der Kanal nicht gesperrt ist.
export async function authorizeRead(path: string): Promise<boolean> {
  const settings = await getSettings();
  if (!settings.livestreamingEnabled) return false;
  const channel = await findChannelByHandle(path);
  return channel !== undefined && channel.bannedAt === null;
}

// ── Live/Offline-Übergänge ──────────────────────────────────────────────────

/** Setzt den Live-Status eines Kanals (aus Hook oder Reconciler). */
export async function setStreamLive(
  channel: DbChannel,
  live: boolean,
  log?: FastifyBaseLogger,
): Promise<void> {
  const stream = await ensureStream(channel.id);
  if (live && stream.status !== 'live') {
    // atomar: nur der erste Aufrufer (Hook ODER Reconciler) gewinnt den Übergang
    const result = await db
      .update(liveStreams)
      .set({ status: 'live', startedAt: Date.now(), endedAt: null })
      .where(and(eq(liveStreams.channelId, channel.id), eq(liveStreams.status, 'offline')));
    if (result.rowsAffected === 0) return;
    markChannelLive(channel.id, true);
    log?.info({ channel: channel.handle }, 'Stream ist live');
    // Abonnenten benachrichtigen (Glocke + Push), mit Cooldown gegen Flackern
    const { notifyFollowersOfLive } = await import('./notifications.js');
    void notifyFollowersOfLive(channel.id, stream.title || channel.name).catch((err) =>
      log?.warn({ err, channel: channel.handle }, 'Live-Benachrichtigung fehlgeschlagen'),
    );
  } else if (!live && stream.status === 'live') {
    // atomar: verhindert doppelte VOD-Erstellung bei Race Hook/Reconciler
    const result = await db
      .update(liveStreams)
      .set({ status: 'offline', endedAt: Date.now() })
      .where(and(eq(liveStreams.channelId, channel.id), eq(liveStreams.status, 'live')));
    if (result.rowsAffected === 0) return;
    markChannelLive(channel.id, false);
    void deleteThumbnail(channel.id).catch(() => {});
    log?.info({ channel: channel.handle }, 'Stream beendet');
    // Aufnahme als VOD sichern (best effort, blockiert das Offline-Setzen nie)
    if (stream.recordVod) {
      const { createVodFromRecording } = await import('./liveRecordings.js');
      void createVodFromRecording(channel, stream, log).catch((err) =>
        log?.warn({ err, channel: channel.handle }, 'VOD-Erstellung fehlgeschlagen'),
      );
    }
  }
}

export async function setStreamLiveByHandle(
  handle: string,
  live: boolean,
  log?: FastifyBaseLogger,
): Promise<void> {
  const channel = await findChannelByHandle(handle);
  if (!channel) return;
  await setStreamLive(channel, live, log);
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

  const readyHandles = new Set(paths.filter((p) => p.ready).map((p) => p.name));

  // Aktuell als live markierte Streams, deren Pfad nicht mehr sendet → offline
  const liveRows = await db
    .select({ stream: liveStreams, channel: channels })
    .from(liveStreams)
    .innerJoin(channels, eq(liveStreams.channelId, channels.id))
    .where(eq(liveStreams.status, 'live'))
    .all();
  for (const { channel } of liveRows) {
    if (!readyHandles.has(channel.handle)) {
      await setStreamLive(channel, false, log);
    }
  }

  // Sendende Pfade, deren Kanal noch nicht als live markiert ist → live;
  // außerdem periodisch ein Vorschaubild greifen (throttled in captureThumbnail).
  for (const handle of readyHandles) {
    const channel = await findChannelByHandle(handle);
    if (channel && channel.bannedAt === null) {
      await setStreamLive(channel, true, log);
      void captureThumbnail(handle, channel.id).catch(() => {});
    }
  }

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
): { whepUrl: string | null; hlsUrl: string | null } {
  const whipBase = settings.mediamtxWhipUrl.trim().replace(/\/+$/, '');
  const hlsBase = settings.mediamtxHlsUrl.trim().replace(/\/+$/, '');
  return {
    whepUrl: whipBase ? `${whipBase}/${handle}/whep` : null,
    hlsUrl: hlsBase ? `${hlsBase}/${handle}/index.m3u8` : null,
  };
}

export function toPublicLiveStream(
  stream: DbLiveStream,
  channel: DbChannel,
  viewers: number,
  settings: InstanceSettings,
): PublicLiveStream {
  const live = stream.status === 'live';
  const urls = live ? playbackUrls(channel.handle, settings) : { whepUrl: null, hlsUrl: null };
  return {
    id: stream.id,
    status: stream.status,
    title: stream.title || channel.name,
    description: stream.description,
    category: stream.category,
    tags: parseTags(stream.tags),
    viewers,
    startedAt: stream.startedAt,
    thumbnailUrl: live ? mediaUrl(liveThumbnailPath(channel.id)) : null,
    channel: {
      id: channel.id,
      handle: channel.handle,
      name: channel.name,
      avatarUrl: mediaUrl(channel.avatarPath),
    },
    whepUrl: urls.whepUrl,
    hlsUrl: urls.hlsUrl,
  };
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
    ingest: {
      rtmpUrl: settings.mediamtxRtmpUrl.trim(),
      streamPath: handle,
      whipUrl: whipBase ? `${whipBase}/${handle}/whip` : '',
      whepUrl: whipBase ? `${whipBase}/${handle}/whep` : '',
      hlsUrl: hlsBase ? `${hlsBase}/${handle}/index.m3u8` : '',
      moqUrl: moqBase ? `${moqBase}/${handle}/publish` : '',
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
  return getViewerCount(streamPath(channel));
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
    const viewers = await getViewerCount(channel.handle);
    result.push(toPublicLiveStream(stream, channel, viewers, settings));
  }
  return result;
}

// Admin: laufenden Stream zwangsweise beenden (MediaMTX-Publisher kicken + offline).
export async function killStream(channel: DbChannel, log?: FastifyBaseLogger): Promise<void> {
  await kickPublisher(streamPath(channel)).catch(() => {});
  await setStreamLive(channel, false, log);
}
