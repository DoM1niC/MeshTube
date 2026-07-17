import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import {
  channelLinksSchema,
  type ChannelLink,
  type CreateChannelRequest,
  type PublicChannel,
  type UpdateChannelRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { channelFollowers, channels, follows, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { isChannelLive } from '../lib/liveState.js';
import { deleteMediaDir, deleteMediaFile, mediaUrl, processImage, saveMediaFile } from './media.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';

export type DbChannel = typeof channels.$inferSelect;
// Drizzle-Transaktionstyp (für Aufrufe innerhalb der User-Registrierung)
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Kanal-Links liegen als JSON-Text in der DB; defensiv parsen (nie werfen).
export function parseChannelLinks(raw: string | null): ChannelLink[] {
  if (!raw) return [];
  try {
    return channelLinksSchema.parse(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function toPublicChannel(
  channel: DbChannel,
  videoCount?: number,
  subscriberCount?: number,
): PublicChannel {
  return {
    id: channel.id,
    handle: channel.handle,
    name: channel.name,
    description: channel.description,
    links: parseChannelLinks(channel.links),
    avatarUrl: mediaUrl(channel.avatarPath),
    bannerUrl: mediaUrl(channel.bannerPath),
    isDefault: channel.isDefault,
    live: isChannelLive(channel.id),
    createdAt: channel.createdAt,
    ...(videoCount !== undefined ? { videoCount } : {}),
    ...(subscriberCount !== undefined ? { subscriberCount } : {}),
  };
}

export function slugifyHandle(name: string): string {
  const slug = name
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '-')
    // Sonderzeichen entfernen statt ersetzen ("DoM!niC" → "dominic")
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 30);
  return slug.length >= 3 ? slug : `kanal-${slug || uuidv7().slice(-6)}`.slice(0, 30);
}

async function findFreeHandle(dbOrTx: Tx | typeof db, base: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? base : `${base.slice(0, 26)}-${i + 1}`;
    const existing = await dbOrTx
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, candidate))
      .get();
    if (!existing) return candidate;
  }
  return `${base.slice(0, 20)}-${uuidv7().slice(-8)}`;
}

// Freies Handle für importierte Kanäle (aus dem Remote-Kanalnamen)
export async function findFreeHandleForImport(name: string): Promise<string> {
  return findFreeHandle(db, slugifyHandle(name));
}

// Wird in der Registrierungs-Transaktion aufgerufen (lokal UND OIDC).
export async function createDefaultChannel(
  tx: Tx,
  userId: string,
  displayName: string,
): Promise<void> {
  const handle = await findFreeHandle(tx, slugifyHandle(displayName));
  await tx.insert(channels).values({
    id: uuidv7(),
    userId,
    handle,
    name: displayName,
    isDefault: true,
    createdAt: Date.now(),
  });
}

// Selbstheilung für Konten, die vor der Kanal-Logik angelegt wurden.
export async function ensureDefaultChannel(user: DbUser): Promise<void> {
  const existing = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.userId, user.id))
    .get();
  if (existing) return;
  await db.transaction(async (tx) => {
    await createDefaultChannel(tx, user.id, user.displayName);
  });
}

export async function createChannel(user: DbUser, input: CreateChannelRequest): Promise<DbChannel> {
  const settings = await getSettings();
  const countRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(channels)
    .where(eq(channels.userId, user.id))
    .get();
  if ((countRow?.count ?? 0) >= settings.maxChannelsPerUser) {
    throw new ApiError(
      403,
      'CHANNEL_LIMIT',
      `Maximal ${settings.maxChannelsPerUser} Kanäle pro Nutzer.`,
    );
  }

  const handle = input.handle ?? (await findFreeHandle(db, slugifyHandle(input.name)));
  if (input.handle) {
    const taken = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, input.handle))
      .get();
    if (taken) throw new ApiError(409, 'HANDLE_TAKEN', 'Dieses Handle ist bereits vergeben.');
  }

  const channel: typeof channels.$inferInsert = {
    id: uuidv7(),
    userId: user.id,
    handle,
    name: input.name,
    description: input.description ?? '',
    links: JSON.stringify(input.links ?? []),
    isDefault: false,
    createdAt: Date.now(),
  };
  await db.insert(channels).values(channel);
  return (await db.select().from(channels).where(eq(channels.id, channel.id)).get())!;
}

export async function findChannelById(id: string): Promise<DbChannel | undefined> {
  return db.select().from(channels).where(eq(channels.id, id)).get();
}

export async function findChannelByHandle(handle: string): Promise<DbChannel | undefined> {
  return db
    .select()
    .from(channels)
    .where(eq(channels.handle, handle.replace(/^@/, '').toLowerCase()))
    .get();
}

export async function listUserChannels(userId: string): Promise<DbChannel[]> {
  return db.select().from(channels).where(eq(channels.userId, userId)).all();
}

export function assertChannelOwner(channel: DbChannel | undefined, user: DbUser): DbChannel {
  if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  if (channel.userId !== user.id && user.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf diesen Kanal.');
  }
  return channel;
}

export async function updateChannel(
  user: DbUser,
  channelId: string,
  patch: UpdateChannelRequest,
): Promise<DbChannel> {
  const channel = assertChannelOwner(await findChannelById(channelId), user);
  if (patch.handle && patch.handle !== channel.handle) {
    const taken = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, patch.handle))
      .get();
    if (taken) throw new ApiError(409, 'HANDLE_TAKEN', 'Dieses Handle ist bereits vergeben.');
  }
  // links ist ein Array → als JSON-Text in die DB-Spalte
  const { links, ...rest } = patch;
  const dbPatch: Partial<typeof channels.$inferInsert> = { ...rest };
  if (links !== undefined) dbPatch.links = JSON.stringify(links);
  await db.update(channels).set(dbPatch).where(eq(channels.id, channel.id));
  if (patch.name && patch.name !== channel.name) {
    // Kanalname steckt im Such-Index aller Videos des Kanals
    const { reindexChannelVideos } = await import('./search.js');
    await reindexChannelVideos(channel.id).catch(() => {});
  }
  return (await findChannelById(channel.id))!;
}

export async function deleteChannel(user: DbUser, channelId: string): Promise<void> {
  const channel = assertChannelOwner(await findChannelById(channelId), user);
  if (channel.isDefault) {
    throw new ApiError(
      400,
      'CANNOT_DELETE_DEFAULT',
      'Der Standard-Kanal kann nicht gelöscht werden.',
    );
  }
  // Dateien aller Videos des Kanals entfernen
  const channelVideos = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.channelId, channel.id))
    .all();
  for (const video of channelVideos) {
    await deleteMediaDir(`videos/${video.id}`);
  }
  await deleteMediaFile(channel.avatarPath);
  await deleteMediaFile(channel.bannerPath);
  await db.delete(channels).where(eq(channels.id, channel.id));
}

export async function setChannelImage(
  user: DbUser,
  channelId: string,
  kind: 'avatar' | 'banner',
  imageData: Buffer,
): Promise<string> {
  const channel = assertChannelOwner(await findChannelById(channelId), user);
  const processed = await processImage(
    imageData,
    kind === 'avatar' ? { width: 512, height: 512 } : { width: 1920, height: 600 },
  );
  const relPath = await saveMediaFile(
    `channels/${channel.id}`,
    `${kind}-${Date.now()}.webp`,
    processed,
  );
  await deleteMediaFile(kind === 'avatar' ? channel.avatarPath : channel.bannerPath);
  await db
    .update(channels)
    .set(kind === 'avatar' ? { avatarPath: relPath } : { bannerPath: relPath })
    .where(eq(channels.id, channel.id));
  return relPath;
}

export async function channelVideoCount(channelId: string): Promise<number> {
  const row = await db
    .select({ count: sql<number>`count(*)` })
    .from(videos)
    .where(eq(videos.channelId, channelId))
    .get();
  return row?.count ?? 0;
}

/** Abonnenten gesamt: lokale Abos + Remote-Follower (ActivityPub). */
export async function channelSubscriberCount(channelId: string): Promise<number> {
  const [local, remote] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(follows)
      .where(eq(follows.channelId, channelId))
      .get(),
    db
      .select({ count: sql<number>`count(*)` })
      .from(channelFollowers)
      .where(eq(channelFollowers.channelId, channelId))
      .get(),
  ]);
  return (local?.count ?? 0) + (remote?.count ?? 0);
}
