import { and, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { LiveCollaborator, LiveCollabInvite, VideoChannelRef } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, liveStreamCollaborators, liveStreams, notifications } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import {
  assertChannelEditor,
  findChannelByHandle,
  findChannelById,
  listUserChannels,
  type DbChannel,
} from './channels.js';
import { mediaUrl } from './media.js';
import { userAllowsNotification } from './notifications.js';
import { sendPushToUser } from './push.js';
import { msg } from '../lib/i18n.js';
import type { DbUser } from './users.js';

// Mit-Streamer eines Livestreams — das Live-Pendant zu services/collaborations.ts.
//
// Warum mit Zusage statt einfach eintragen: Ohne sie könnte sich jeder Stream
// den Namen eines fremden (womöglich großen) Kanals anheften und so Publikum
// abgreifen. Bei Videos hat der Codebase-Bestand dieselbe Entscheidung
// getroffen; Live darf davon nicht abweichen.

function channelRef(c: DbChannel): VideoChannelRef {
  return { id: c.id, handle: c.handle, name: c.name, avatarUrl: mediaUrl(c.avatarPath) };
}

/** Bearbeiter des sendenden Kanals lädt einen weiteren Kanal (per @handle) ein. */
export async function inviteLiveCollaborator(
  user: DbUser,
  channelId: string,
  handle: string,
): Promise<void> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  const stream = await db
    .select()
    .from(liveStreams)
    .where(eq(liveStreams.channelId, channel.id))
    .get();
  if (!stream) throw new ApiError(404, 'NOT_FOUND', 'Kein Stream für diesen Kanal.');

  const target = await findChannelByHandle(handle);
  if (!target) throw new ApiError(404, 'NOT_FOUND', 'Kein Kanal mit diesem Handle.');
  if (target.id === channel.id) {
    throw new ApiError(400, 'INVALID_TARGET', 'Das ist bereits der sendende Kanal.');
  }
  const existing = await db
    .select({ channelId: liveStreamCollaborators.channelId })
    .from(liveStreamCollaborators)
    .where(
      and(
        eq(liveStreamCollaborators.streamId, stream.id),
        eq(liveStreamCollaborators.channelId, target.id),
      ),
    )
    .get();
  if (existing) throw new ApiError(409, 'ALREADY_INVITED', 'Dieser Kanal ist bereits eingeladen.');

  // Eigene Kanäle brauchen keine Einladung an sich selbst — sonst müsste man
  // seinen Zweitkanal erst per Benachrichtigung bestätigen.
  const ownChannels = new Set((await listUserChannels(user.id)).map(({ channel: c }) => c.id));
  const selfOwned = ownChannels.has(target.id);

  await db.insert(liveStreamCollaborators).values({
    streamId: stream.id,
    channelId: target.id,
    status: selfOwned ? 'accepted' : 'pending',
    invitedByUserId: user.id,
    respondedAt: selfOwned ? Date.now() : null,
    createdAt: Date.now(),
  });
  if (selfOwned) return;

  if (!(await userAllowsNotification(target.userId, 'collab-invite'))) return;
  await db
    .insert(notifications)
    .values({
      id: uuidv7(),
      userId: target.userId,
      type: 'collab-invite',
      actorChannelId: channel.id,
      actorUserId: user.id,
      createdAt: Date.now(),
    })
    .catch(() => {});
  void sendPushToUser(target.userId, {
    kind: 'collab',
    title: msg('Gemeinsam streamen'),
    body: msg('{channel} möchte mit dir streamen.', { channel: channel.name }),
    url: '/studio/collabs',
  }).catch(() => {});
}

/** Bearbeiter des eingeladenen Kanals nimmt an oder lehnt ab. */
export async function respondLiveCollaboration(
  user: DbUser,
  streamId: string,
  channelId: string,
  accept: boolean,
): Promise<void> {
  const row = await db
    .select()
    .from(liveStreamCollaborators)
    .where(
      and(
        eq(liveStreamCollaborators.streamId, streamId),
        eq(liveStreamCollaborators.channelId, channelId),
      ),
    )
    .get();
  if (!row || row.status !== 'pending') {
    throw new ApiError(404, 'NOT_FOUND', 'Einladung nicht gefunden.');
  }
  await assertChannelEditor(await findChannelById(channelId), user);

  if (!accept) {
    await db
      .delete(liveStreamCollaborators)
      .where(
        and(
          eq(liveStreamCollaborators.streamId, streamId),
          eq(liveStreamCollaborators.channelId, channelId),
        ),
      );
    return;
  }
  await db
    .update(liveStreamCollaborators)
    .set({ status: 'accepted', respondedAt: Date.now() })
    .where(
      and(
        eq(liveStreamCollaborators.streamId, streamId),
        eq(liveStreamCollaborators.channelId, channelId),
      ),
    );

  if (!(await userAllowsNotification(row.invitedByUserId, 'collab-accepted'))) return;
  await db
    .insert(notifications)
    .values({
      id: uuidv7(),
      userId: row.invitedByUserId,
      type: 'collab-accepted',
      actorChannelId: channelId,
      createdAt: Date.now(),
    })
    .catch(() => {});
}

/** Entfernen darf der sendende Kanal ODER der Mit-Streamer (sich selbst). */
export async function removeLiveCollaborator(
  user: DbUser,
  streamId: string,
  channelId: string,
): Promise<void> {
  const stream = await db.select().from(liveStreams).where(eq(liveStreams.id, streamId)).get();
  if (!stream) throw new ApiError(404, 'NOT_FOUND', 'Stream nicht gefunden.');

  // Eine der beiden Seiten genügt — deshalb der erste Versuch mit Fallback
  // statt einer harten Prüfung auf den sendenden Kanal.
  try {
    await assertChannelEditor(await findChannelById(stream.channelId), user);
  } catch {
    await assertChannelEditor(await findChannelById(channelId), user);
  }
  await db
    .delete(liveStreamCollaborators)
    .where(
      and(
        eq(liveStreamCollaborators.streamId, streamId),
        eq(liveStreamCollaborators.channelId, channelId),
      ),
    );
}

/** Nur ZUGESAGTE Mit-Streamer — das ist, was Zuschauer zu sehen bekommen. */
export async function acceptedLiveCollaborators(streamId: string): Promise<VideoChannelRef[]> {
  const rows = await db
    .select({ channel: channels })
    .from(liveStreamCollaborators)
    .innerJoin(channels, eq(liveStreamCollaborators.channelId, channels.id))
    .where(
      and(
        eq(liveStreamCollaborators.streamId, streamId),
        eq(liveStreamCollaborators.status, 'accepted'),
      ),
    )
    .all();
  return rows.map(({ channel }) => channelRef(channel));
}

/** Studio-Sicht: inklusive offener Einladungen. */
export async function listLiveCollaborators(streamId: string): Promise<LiveCollaborator[]> {
  const rows = await db
    .select({ row: liveStreamCollaborators, channel: channels })
    .from(liveStreamCollaborators)
    .innerJoin(channels, eq(liveStreamCollaborators.channelId, channels.id))
    .where(eq(liveStreamCollaborators.streamId, streamId))
    .all();
  return rows.map(({ row, channel }) => ({
    channel: channelRef(channel),
    status: row.status,
    createdAt: row.createdAt,
  }));
}

/** Offene Live-Einladungen an die Kanäle dieses Nutzers. */
export async function listLiveInvitesForUser(user: DbUser): Promise<LiveCollabInvite[]> {
  const mine = (await listUserChannels(user.id)).map(({ channel }) => channel);
  if (mine.length === 0) return [];
  const byId = new Map(mine.map((c) => [c.id, c]));

  const rows = await db
    .select({ row: liveStreamCollaborators, stream: liveStreams, owner: channels })
    .from(liveStreamCollaborators)
    .innerJoin(liveStreams, eq(liveStreamCollaborators.streamId, liveStreams.id))
    .innerJoin(channels, eq(liveStreams.channelId, channels.id))
    .where(eq(liveStreamCollaborators.status, 'pending'))
    .all();

  return rows
    .filter(({ row }) => byId.has(row.channelId))
    .map(({ row, stream, owner }) => ({
      streamId: stream.id,
      streamTitle: stream.title || owner.name,
      ownerChannel: channelRef(owner),
      invitedChannel: channelRef(byId.get(row.channelId)!),
      createdAt: row.createdAt,
    }));
}
