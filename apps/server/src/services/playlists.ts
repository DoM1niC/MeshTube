import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { PublicVideo } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, playlistItems, playlists, users, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { mediaUrl } from './media.js';
import { toPublicVideo } from './videos.js';
import type { DbUser } from './users.js';

export type DbPlaylist = typeof playlists.$inferSelect;
export type PlaylistVisibility = 'public' | 'unlisted' | 'private';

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

async function itemCount(playlistId: string): Promise<number> {
  const row = await db
    .select({ c: sql<number>`count(*)` })
    .from(playlistItems)
    .where(eq(playlistItems.playlistId, playlistId))
    .get();
  return row?.c ?? 0;
}

async function coverUrl(playlistId: string): Promise<string | null> {
  const row = await db
    .select({ thumb: videos.thumbnailPath })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .where(eq(playlistItems.playlistId, playlistId))
    .orderBy(asc(playlistItems.position))
    .limit(1)
    .get();
  return mediaUrl(row?.thumb ?? null);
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
    coverUrl: await coverUrl(playlist.id),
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
): Promise<{ playlist: PublicPlaylist; items: PublicVideo[] }> {
  const playlist = await db.select().from(playlists).where(eq(playlists.id, playlistId)).get();
  if (!playlist) throw new ApiError(404, 'NOT_FOUND', 'Playlist nicht gefunden.');
  const isOwner = viewer !== null && (playlist.userId === viewer.id || viewer.role === 'admin');
  if (playlist.visibility === 'private' && !isOwner) {
    throw new ApiError(404, 'NOT_FOUND', 'Playlist nicht gefunden.');
  }

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(eq(playlistItems.playlistId, playlistId))
    .orderBy(asc(playlistItems.position))
    .all();

  const now = Date.now();
  const visible = rows.filter(({ video, channel }) => {
    if (isOwner || (viewer && channel.userId === viewer.id)) return true;
    return (
      video.visibility !== 'private' &&
      video.status === 'ready' &&
      (video.publishedAt === null || video.publishedAt <= now)
    );
  });

  return {
    playlist: await toPublicPlaylist(playlist, viewer),
    items: await Promise.all(visible.map((r) => toPublicVideo(r.video, r.channel))),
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
): Promise<void> {
  const playlist = await getOwnedPlaylist(user, playlistId);
  const { getVideoForViewer } = await import('./videos.js');
  await getVideoForViewer(videoId, user); // Video muss für den Nutzer sichtbar sein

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

export async function addToWatchLater(user: DbUser, videoId: string): Promise<void> {
  const wl = await getOrCreateWatchLater(user);
  await addVideoToPlaylist(user, wl.id, videoId);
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

// Watch-Later-Videos, neueste zuerst; nicht mehr sichtbare (privat/gesperrt) raus.
export async function getWatchLater(user: DbUser): Promise<PublicVideo[]> {
  const wl = await getOrCreateWatchLater(user);
  const rows = await db
    .select({ video: videos, channel: channels })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(eq(playlistItems.playlistId, wl.id))
    .orderBy(desc(playlistItems.addedAt))
    .all();
  const now = Date.now();
  const visible = rows.filter(({ video, channel }) => {
    if (channel.userId === user.id) return true;
    return (
      video.visibility !== 'private' &&
      video.status === 'ready' &&
      (video.publishedAt === null || video.publishedAt <= now)
    );
  });
  return Promise.all(visible.map((r) => toPublicVideo(r.video, r.channel)));
}
