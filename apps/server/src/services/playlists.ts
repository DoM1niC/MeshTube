import { and, asc, desc, eq, ne, notInArray, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { PublicVideo } from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channels,
  playlistItems,
  playlists,
  remoteActors,
  remoteVideos,
  users,
  videos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { canViewChannel } from './channelAccess.js';
import { canViewVideoByAudience } from './videoAudience.js';
import { mediaUrl, videoMediaUrl } from './media.js';
import {
  findRemoteVideoWithActor,
  toRemoteVideoDto,
  type RemoteVideoDto,
} from './remoteInteractions.js';
import { toPublicVideo } from './videos.js';
import type { DbVideo } from './videos.js';
import type { DbChannel } from './channels.js';
import type { DbUser } from './users.js';

export type DbPlaylist = typeof playlists.$inferSelect;
export type PlaylistVisibility = 'public' | 'unlisted' | 'private';
export type PlaylistItemKind = 'local' | 'remote';

// Ein Playlist-/Watch-Later-Eintrag ist lokal ODER föderiert (Remote) — das
// Frontend rendert entsprechend VideoCard bzw. RemoteVideoCard.
export type PlaylistEntry =
  { kind: 'local'; video: PublicVideo } | { kind: 'remote'; video: RemoteVideoDto };

export interface PublicPlaylist {
  id: string;
  title: string;
  description: string;
  visibility: PlaylistVisibility;
  itemCount: number;
  /** Thumbnail des ersten Videos als Cover */
  coverUrl: string | null;
  owner: { id: string; displayName: string; avatarUrl: string | null };
  isOwner: boolean;
  createdAt: number;
  updatedAt: number;
}

// Zählt nur Einträge, deren Ziel-Video noch existiert (JOIN filtert verwaiste
// Zeilen). playlist_items hat seit der Polymorphie keinen FK-Cascade mehr, daher
// nicht blind count(*), sonst würde der Zähler gelöschte Videos mitzählen.
async function itemCount(playlistId: string): Promise<number> {
  const local = await db
    .select({ c: sql<number>`count(*)` })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'local')))
    .get();
  const remote = await db
    .select({ c: sql<number>`count(*)` })
    .from(playlistItems)
    .innerJoin(remoteVideos, eq(playlistItems.videoId, remoteVideos.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'remote')))
    .get();
  return (local?.c ?? 0) + (remote?.c ?? 0);
}

// Sichtbarkeitsregel für ein lokales Playlist-Video. EINE Stelle, damit
// Einträge und Titelbild nicht auseinanderlaufen.
async function canSeePlaylistVideo(
  video: DbVideo,
  channel: DbChannel,
  viewer: DbUser | null,
  isOwner: boolean,
  now: number,
): Promise<boolean> {
  if (isOwner || (viewer && channel.userId === viewer.id)) return true;
  return (
    // private/circle: nur für Berechtigte (unlisted bleibt über die Liste erreichbar)
    (await canViewVideoByAudience(video, channel, viewer)) &&
    video.status === 'ready' &&
    (video.publishedAt === null || video.publishedAt <= now) &&
    channel.bannedAt === null &&
    // Kanal-Sichtbarkeit (private/registered/circle) auch in Playlists erzwingen
    (await canViewChannel(channel, viewer))
  );
}

async function coverUrl(
  playlistId: string,
  viewer: DbUser | null,
  isOwner: boolean,
): Promise<string | null> {
  // Erstes für DIESEN Zuschauer sichtbares Item nach Position (JOIN überspringt
  // Verwaiste). Ohne die Sichtbarkeitsprüfung verriet das Titelbild einer
  // geteilten Playlist die ID eines privaten Videos an der Position 0 — das
  // Bild lud nie, die Existenz war aber preisgegeben.
  const now = Date.now();
  const localCandidates = await db
    .select({ video: videos, channel: channels, position: playlistItems.position })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'local')))
    .orderBy(asc(playlistItems.position))
    .limit(20)
    .all();
  let local: { thumb: string | null; videoId: string; position: number } | null = null;
  for (const row of localCandidates) {
    if (await canSeePlaylistVideo(row.video, row.channel, viewer, isOwner, now)) {
      local = { thumb: row.video.thumbnailPath, videoId: row.video.id, position: row.position };
      break;
    }
  }
  const remote = await db
    .select({ thumb: remoteVideos.thumbnailUrl, position: playlistItems.position })
    .from(playlistItems)
    .innerJoin(remoteVideos, eq(playlistItems.videoId, remoteVideos.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'remote')))
    .orderBy(asc(playlistItems.position))
    .limit(1)
    .get();
  if (local && (!remote || local.position <= remote.position))
    return videoMediaUrl(local.thumb, local.videoId);
  if (remote) return remote.thumb ?? null; // Remote-Thumbnail ist bereits eine URL
  return null;
}

// Lädt die Einträge einer Playlist gemischt (lokal + remote) mit Position/addedAt,
// erzwingt die Sichtbarkeit lokaler Videos. Sortierung übernimmt der Aufrufer.
async function loadPlaylistEntries(
  playlistId: string,
  viewer: DbUser | null,
  isOwner: boolean,
): Promise<Array<{ position: number; addedAt: number; entry: PlaylistEntry }>> {
  const now = Date.now();
  const localRows = await db
    .select({
      video: videos,
      channel: channels,
      position: playlistItems.position,
      addedAt: playlistItems.addedAt,
    })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'local')))
    .all();
  const remoteRows = await db
    .select({
      video: remoteVideos,
      actor: remoteActors,
      position: playlistItems.position,
      addedAt: playlistItems.addedAt,
    })
    .from(playlistItems)
    .innerJoin(remoteVideos, eq(playlistItems.videoId, remoteVideos.id))
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(and(eq(playlistItems.playlistId, playlistId), eq(playlistItems.kind, 'remote')))
    .all();

  const localVisible: typeof localRows = [];
  for (const row of localRows) {
    if (await canSeePlaylistVideo(row.video, row.channel, viewer ?? null, isOwner, now)) {
      localVisible.push(row);
    }
  }

  return [
    ...(await Promise.all(
      localVisible.map(async (r) => ({
        position: r.position,
        addedAt: r.addedAt,
        entry: { kind: 'local' as const, video: await toPublicVideo(r.video, r.channel) },
      })),
    )),
    ...remoteRows.map((r) => ({
      position: r.position,
      addedAt: r.addedAt,
      entry: { kind: 'remote' as const, video: toRemoteVideoDto(r.video, r.actor) },
    })),
  ];
}

async function toPublicPlaylist(
  playlist: DbPlaylist,
  viewer: DbUser | null,
): Promise<PublicPlaylist> {
  const owner = await db.select().from(users).where(eq(users.id, playlist.userId)).get();
  return {
    id: playlist.id,
    title: playlist.title,
    description: playlist.description,
    visibility: playlist.visibility,
    itemCount: await itemCount(playlist.id),
    coverUrl: await coverUrl(playlist.id, viewer, viewer?.id === playlist.userId),
    owner: {
      id: playlist.userId,
      displayName: owner?.displayName ?? 'Unbekannt',
      avatarUrl: mediaUrl(owner?.avatarPath ?? null),
    },
    isOwner: viewer?.id === playlist.userId,
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt,
  };
}

export async function createPlaylist(
  user: DbUser,
  input: { title: string; description?: string; visibility?: PlaylistVisibility },
): Promise<PublicPlaylist> {
  const count = await db
    .select({ c: sql<number>`count(*)` })
    .from(playlists)
    // Die versteckte „Später ansehen"-Liste zählt nicht gegen das 100er-Limit
    .where(and(eq(playlists.userId, user.id), ne(playlists.kind, 'watch-later')))
    .get();
  if ((count?.c ?? 0) >= 100) {
    throw new ApiError(403, 'PLAYLIST_LIMIT', 'Maximal 100 Playlists pro Nutzer.');
  }
  const id = uuidv7();
  const now = Date.now();
  await db.insert(playlists).values({
    id,
    userId: user.id,
    title: input.title.trim(),
    description: (input.description ?? '').trim(),
    visibility: input.visibility ?? 'private',
    createdAt: now,
    updatedAt: now,
  });
  const row = (await db.select().from(playlists).where(eq(playlists.id, id)).get())!;
  return toPublicPlaylist(row, user);
}

// Eigene Playlists; mit videoId → enthält-Flag für den „Speichern"-Dialog
export async function listMyPlaylists(
  user: DbUser,
  videoId?: string,
): Promise<Array<PublicPlaylist & { containsVideo?: boolean }>> {
  const rows = await db
    .select()
    .from(playlists)
    // Die „Später ansehen"-Liste hat ihre eigene Seite → hier ausblenden
    .where(and(eq(playlists.userId, user.id), ne(playlists.kind, 'watch-later')))
    .orderBy(desc(playlists.updatedAt))
    .all();
  const result: Array<PublicPlaylist & { containsVideo?: boolean }> = [];
  for (const row of rows) {
    const pub = await toPublicPlaylist(row, user);
    if (videoId) {
      const item = await db
        .select({ videoId: playlistItems.videoId })
        .from(playlistItems)
        .where(and(eq(playlistItems.playlistId, row.id), eq(playlistItems.videoId, videoId)))
        .get();
      result.push({ ...pub, containsVideo: item !== undefined });
    } else {
      result.push(pub);
    }
  }
  return result;
}

async function getOwnedPlaylist(user: DbUser, playlistId: string): Promise<DbPlaylist> {
  const playlist = await db.select().from(playlists).where(eq(playlists.id, playlistId)).get();
  if (!playlist) throw new ApiError(404, 'NOT_FOUND', 'Playlist nicht gefunden.');
  if (playlist.userId !== user.id && user.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf diese Playlist.');
  }
  return playlist;
}

// Sichtbarkeit: private nur Owner (404), unlisted per Link, public überall
export async function getPlaylistForViewer(
  playlistId: string,
  viewer: DbUser | null,
): Promise<{ playlist: PublicPlaylist; items: PlaylistEntry[] }> {
  const playlist = await db.select().from(playlists).where(eq(playlists.id, playlistId)).get();
  if (!playlist) throw new ApiError(404, 'NOT_FOUND', 'Playlist nicht gefunden.');
  const isOwner = viewer !== null && (playlist.userId === viewer.id || viewer.role === 'admin');
  if (playlist.visibility === 'private' && !isOwner) {
    throw new ApiError(404, 'NOT_FOUND', 'Playlist nicht gefunden.');
  }

  const entries = await loadPlaylistEntries(playlistId, viewer, isOwner);
  entries.sort((a, b) => a.position - b.position);
  return {
    playlist: await toPublicPlaylist(playlist, viewer),
    items: entries.map((e) => e.entry),
  };
}

export async function updatePlaylist(
  user: DbUser,
  playlistId: string,
  patch: { title?: string; description?: string; visibility?: PlaylistVisibility },
): Promise<PublicPlaylist> {
  const playlist = await getOwnedPlaylist(user, playlistId);
  await db
    .update(playlists)
    .set({ ...patch, updatedAt: Date.now() })
    .where(eq(playlists.id, playlist.id));
  const row = (await db.select().from(playlists).where(eq(playlists.id, playlist.id)).get())!;
  return toPublicPlaylist(row, user);
}

export async function deletePlaylist(user: DbUser, playlistId: string): Promise<void> {
  const playlist = await getOwnedPlaylist(user, playlistId);
  await db.delete(playlists).where(eq(playlists.id, playlist.id));
}

export async function addVideoToPlaylist(
  user: DbUser,
  playlistId: string,
  videoId: string,
  kind: PlaylistItemKind = 'local',
): Promise<void> {
  const playlist = await getOwnedPlaylist(user, playlistId);
  if (kind === 'remote') {
    // Remote-Video muss existieren (öffentlich per Natur; wirft 404 sonst)
    await findRemoteVideoWithActor(videoId);
  } else {
    const { getVideoForViewer } = await import('./videos.js');
    await getVideoForViewer(videoId, user); // lokal: für den Nutzer sichtbar?
  }

  const maxPos = await db
    .select({ m: sql<number>`coalesce(max(${playlistItems.position}), 0)` })
    .from(playlistItems)
    .where(eq(playlistItems.playlistId, playlist.id))
    .get();
  await db
    .insert(playlistItems)
    .values({
      playlistId: playlist.id,
      videoId,
      kind,
      position: (maxPos?.m ?? 0) + 1,
      addedAt: Date.now(),
    })
    .onConflictDoNothing();
  await db.update(playlists).set({ updatedAt: Date.now() }).where(eq(playlists.id, playlist.id));
}

export async function removeVideoFromPlaylist(
  user: DbUser,
  playlistId: string,
  videoId: string,
): Promise<void> {
  const playlist = await getOwnedPlaylist(user, playlistId);
  await db
    .delete(playlistItems)
    .where(and(eq(playlistItems.playlistId, playlist.id), eq(playlistItems.videoId, videoId)));
  await db.update(playlists).set({ updatedAt: Date.now() }).where(eq(playlists.id, playlist.id));
}

// ── „Später ansehen" (system-Playlist, 1 pro Nutzer) ────────────────────

export async function getOrCreateWatchLater(user: DbUser): Promise<DbPlaylist> {
  const existing = await db
    .select()
    .from(playlists)
    .where(and(eq(playlists.userId, user.id), eq(playlists.kind, 'watch-later')))
    .get();
  if (existing) return existing;
  const id = uuidv7();
  const now = Date.now();
  // onConflictDoNothing + Re-Select: bei zwei parallelen Erst-Adds gewinnt dank
  // des partiellen Unique-Index (playlists_watch_later_uq) genau eine Zeile.
  await db
    .insert(playlists)
    .values({
      id,
      userId: user.id,
      title: 'Später ansehen',
      visibility: 'private',
      kind: 'watch-later',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  return (await db
    .select()
    .from(playlists)
    .where(and(eq(playlists.userId, user.id), eq(playlists.kind, 'watch-later')))
    .get())!;
}

export async function addToWatchLater(
  user: DbUser,
  videoId: string,
  kind: PlaylistItemKind = 'local',
): Promise<void> {
  const wl = await getOrCreateWatchLater(user);
  await addVideoToPlaylist(user, wl.id, videoId, kind);
}

export async function removeFromWatchLater(user: DbUser, videoId: string): Promise<void> {
  const wl = await getOrCreateWatchLater(user);
  await removeVideoFromPlaylist(user, wl.id, videoId);
}

// Wie removeFromWatchLater, legt aber KEINE WL-Liste an (für den Auto-Remove beim
// Fertigschauen — nur userId statt DbUser nötig).
export async function removeFromWatchLaterIfPresent(
  userId: string,
  videoId: string,
): Promise<void> {
  const wl = await db
    .select({ id: playlists.id })
    .from(playlists)
    .where(and(eq(playlists.userId, userId), eq(playlists.kind, 'watch-later')))
    .get();
  if (!wl) return;
  await db
    .delete(playlistItems)
    .where(and(eq(playlistItems.playlistId, wl.id), eq(playlistItems.videoId, videoId)));
}

// Watch-Later-Einträge (lokal + remote), neueste zuerst; nicht mehr sichtbare
// lokale Videos (privat/gesperrt) raus.
export async function getWatchLater(user: DbUser): Promise<PlaylistEntry[]> {
  const wl = await getOrCreateWatchLater(user);
  const entries = await loadPlaylistEntries(wl.id, user, true);
  entries.sort((a, b) => b.addedAt - a.addedAt);
  return entries.map((e) => e.entry);
}

// Verwaiste Einträge entsorgen, deren Ziel-Video nicht mehr existiert. Seit
// playlist_items polymorph ist (lokal ODER remote) und keinen FK-Cascade mehr
// hat, hinterlassen mehrere Löschpfade Waisen: lokale Videos via Kanal-/User-
// Löschung (DB-Cascade umgeht deleteVideo), Remote-Videos via Unfollow/AP-Delete/
// Alt-Video-Watchdog. itemCount/coverUrl ignorieren Waisen bereits per JOIN —
// diese GC (periodisch im Maintenance-Tick) hält zusätzlich die Tabelle sauber.
export async function pruneOrphanedPlaylistItems(): Promise<void> {
  await db
    .delete(playlistItems)
    .where(
      or(
        and(
          eq(playlistItems.kind, 'local'),
          notInArray(playlistItems.videoId, db.select({ id: videos.id }).from(videos)),
        ),
        and(
          eq(playlistItems.kind, 'remote'),
          notInArray(playlistItems.videoId, db.select({ id: remoteVideos.id }).from(remoteVideos)),
        ),
      ),
    );
}
