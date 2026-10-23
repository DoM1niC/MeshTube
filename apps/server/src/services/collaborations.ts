import { and, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { CollabInvite, VideoChannelRef, VideoCollaborator } from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channelEditors,
  channels,
  notifications,
  videoCollaborators,
  videos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import {
  assertChannelEditor,
  findChannelByHandle,
  findChannelById,
  isChannelEditor,
  type DbChannel,
} from './channels.js';
import { mediaUrl, videoMediaUrl } from './media.js';
import { userAllowsNotification } from './notifications.js';
import { sendPushToUser, videoPushImage } from './push.js';
import { msg } from '../lib/i18n.js';
import type { DbUser } from './users.js';

function channelRef(c: DbChannel): VideoChannelRef {
  return { id: c.id, handle: c.handle, name: c.name, avatarUrl: mediaUrl(c.avatarPath) };
}

async function isEditorOfChannel(channelId: string, user: DbUser): Promise<boolean> {
  const channel = await findChannelById(channelId);
  if (!channel) return false;
  if (channel.userId === user.id || user.role === 'admin') return true;
  return isChannelEditor(channelId, user.id);
}

// ── Einladen / Antworten / Entfernen ─────────────────────────────────

/** Bearbeiter des Video-Kanals lädt einen weiteren Kanal (per @handle) als Mit-Produzent ein. */
export async function inviteCollaborator(
  user: DbUser,
  videoId: string,
  handle: string,
): Promise<void> {
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  await assertChannelEditor(await findChannelById(video.channelId), user);

  const target = await findChannelByHandle(handle);
  if (!target) throw new ApiError(404, 'NOT_FOUND', 'Kein Kanal mit diesem Handle.');
  if (target.id === video.channelId) {
    throw new ApiError(400, 'INVALID_TARGET', 'Das ist bereits der Haupt-Kanal des Videos.');
  }
  const existing = await db
    .select({ channelId: videoCollaborators.channelId })
    .from(videoCollaborators)
    .where(
      and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.channelId, target.id)),
    )
    .get();
  if (existing) throw new ApiError(409, 'ALREADY_INVITED', 'Dieser Kanal ist bereits eingeladen.');

  await db.insert(videoCollaborators).values({
    videoId,
    channelId: target.id,
    status: 'pending',
    invitedByUserId: user.id,
    createdAt: Date.now(),
  });

  // Inhaber des eingeladenen Kanals benachrichtigen (sofern nicht abbestellt)
  if (!(await userAllowsNotification(target.userId, 'collab-invite'))) return;
  await db
    .insert(notifications)
    .values({
      id: uuidv7(),
      userId: target.userId,
      type: 'collab-invite',
      videoId,
      actorChannelId: video.channelId,
      actorUserId: user.id,
      createdAt: Date.now(),
    })
    .catch(() => {});
  void videoPushImage(videoId)
    .catch(() => undefined)
    .then((image) =>
      sendPushToUser(target.userId, {
        kind: 'collab',
        title: msg('Collab-Einladung'),
        body: video.title,
        url: '/studio/collabs',
        image,
      }),
    )
    .catch(() => {});
}

/** Bearbeiter des eingeladenen Kanals nimmt an oder lehnt ab. */
export async function respondCollaboration(
  user: DbUser,
  videoId: string,
  channelId: string,
  accept: boolean,
): Promise<void> {
  const row = await db
    .select()
    .from(videoCollaborators)
    .where(
      and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.channelId, channelId)),
    )
    .get();
  if (!row || row.status !== 'pending') {
    throw new ApiError(404, 'NOT_FOUND', 'Einladung nicht gefunden.');
  }
  await assertChannelEditor(await findChannelById(channelId), user);

  if (!accept) {
    await db
      .delete(videoCollaborators)
      .where(
        and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.channelId, channelId)),
      );
    return;
  }

  await db
    .update(videoCollaborators)
    .set({ status: 'accepted', respondedAt: Date.now() })
    .where(
      and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.channelId, channelId)),
    );

  // Einladenden benachrichtigen (sofern nicht abbestellt)
  if (!(await userAllowsNotification(row.invitedByUserId, 'collab-accepted'))) return;
  await db
    .insert(notifications)
    .values({
      id: uuidv7(),
      userId: row.invitedByUserId,
      type: 'collab-accepted',
      videoId,
      actorChannelId: channelId,
      createdAt: Date.now(),
    })
    .catch(() => {});
}

/** Entfernen: Bearbeiter des Video-Kanals ODER des Collab-Kanals (entfernt sich selbst). */
export async function removeCollaborator(
  user: DbUser,
  videoId: string,
  channelId: string,
): Promise<void> {
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  const allowed =
    user.role === 'admin' ||
    (await isEditorOfChannel(video.channelId, user)) ||
    (await isEditorOfChannel(channelId, user));
  if (!allowed) throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff.');
  await db
    .delete(videoCollaborators)
    .where(
      and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.channelId, channelId)),
    );
}

// ── Abfragen ─────────────────────────────────────────────────────────

/** Angenommene Collab-Kanäle (für die Anzeige am Video). */
export async function acceptedCollaborators(videoId: string): Promise<VideoChannelRef[]> {
  return (await acceptedCollaboratorsFor([videoId])).get(videoId) ?? [];
}

/** Dasselbe für eine ganze Liste in EINER Abfrage (Video-ID → Kanäle). */
export async function acceptedCollaboratorsFor(
  videoIds: readonly string[],
): Promise<Map<string, VideoChannelRef[]>> {
  const byVideo = new Map<string, VideoChannelRef[]>();
  if (videoIds.length === 0) return byVideo;
  const rows = await db
    .select({ videoId: videoCollaborators.videoId, c: channels })
    .from(videoCollaborators)
    .innerJoin(channels, eq(videoCollaborators.channelId, channels.id))
    .where(
      and(
        inArray(videoCollaborators.videoId, [...new Set(videoIds)]),
        eq(videoCollaborators.status, 'accepted'),
      ),
    )
    .all();
  for (const r of rows) {
    const list = byVideo.get(r.videoId) ?? [];
    list.push(channelRef(r.c));
    byVideo.set(r.videoId, list);
  }
  return byVideo;
}

/** Studio-Sicht: alle Collaborators inkl. offener Einladungen. */
export async function listVideoCollaborators(videoId: string): Promise<VideoCollaborator[]> {
  const rows = await db
    .select({
      c: channels,
      status: videoCollaborators.status,
      createdAt: videoCollaborators.createdAt,
    })
    .from(videoCollaborators)
    .innerJoin(channels, eq(videoCollaborators.channelId, channels.id))
    .where(eq(videoCollaborators.videoId, videoId))
    .all();
  return rows.map((r) => ({
    channel: channelRef(r.c),
    status: r.status,
    createdAt: r.createdAt,
  }));
}

/** Wirft, wenn der Nutzer das Video nicht bearbeiten darf (Video-Kanal- ODER Collab-Bearbeiter). */
export async function assertVideoEditor(user: DbUser, videoId: string): Promise<void> {
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  if (await isEditorOfChannel(video.channelId, user)) return;
  if (await isVideoCollabEditor(videoId, user)) return;
  throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf dieses Video.');
}

/** Ist der Nutzer Bearbeiter eines ANGENOMMENEN Collab-Kanals dieses Videos? (Rechte) */
export async function isVideoCollabEditor(videoId: string, user: DbUser): Promise<boolean> {
  const rows = await db
    .select({ channelId: videoCollaborators.channelId })
    .from(videoCollaborators)
    .where(and(eq(videoCollaborators.videoId, videoId), eq(videoCollaborators.status, 'accepted')))
    .all();
  for (const r of rows) {
    if (await isEditorOfChannel(r.channelId, user)) return true;
  }
  return false;
}

/** Kanal-IDs, die der Nutzer verwaltet (Inhaber + Bearbeiter). */
async function managedChannelIds(userId: string): Promise<string[]> {
  const [owned, edited] = await Promise.all([
    db.select({ id: channels.id }).from(channels).where(eq(channels.userId, userId)).all(),
    db
      .select({ id: channelEditors.channelId })
      .from(channelEditors)
      .where(eq(channelEditors.userId, userId))
      .all(),
  ]);
  return [...new Set([...owned.map((r) => r.id), ...edited.map((r) => r.id)])];
}

/** Offene Collab-Einladungen für den Nutzer (Einladungen-Seite). */
export async function listInvitesForUser(user: DbUser): Promise<CollabInvite[]> {
  const channelIds = await managedChannelIds(user.id);
  if (channelIds.length === 0) return [];
  const invited = alias(channels, 'invited_channel');
  const owner = alias(channels, 'owner_channel');
  const rows = await db
    .select({
      videoId: videoCollaborators.videoId,
      createdAt: videoCollaborators.createdAt,
      video: videos,
      invited,
      owner,
    })
    .from(videoCollaborators)
    .innerJoin(videos, eq(videoCollaborators.videoId, videos.id))
    .innerJoin(invited, eq(videoCollaborators.channelId, invited.id))
    .innerJoin(owner, eq(videos.channelId, owner.id))
    .where(
      and(
        eq(videoCollaborators.status, 'pending'),
        inArray(videoCollaborators.channelId, channelIds),
      ),
    )
    .all();
  return Promise.all(
    rows.map(async (r) => ({
      videoId: r.videoId,
      videoTitle: r.video.title,
      thumbnailUrl: await videoMediaUrl(r.video.thumbnailPath, r.videoId),
      ownerChannel: channelRef(r.owner),
      invitedChannel: channelRef(r.invited),
      createdAt: r.createdAt,
    })),
  );
}
