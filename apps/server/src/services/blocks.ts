import { and, eq, isNotNull, notInArray, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { BlockedChannel } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channelBlocks, channels, remoteActors, remoteVideos, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { mediaUrl } from './media.js';

/** Lokale Kanal-IDs, die dieser Nutzer blockiert hat (Feed-Ausschluss). */
export async function blockedChannelIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ channelId: channelBlocks.channelId })
    .from(channelBlocks)
    .where(and(eq(channelBlocks.userId, userId), isNotNull(channelBlocks.channelId)))
    .all();
  return rows.map((r) => r.channelId).filter((id): id is string => id !== null);
}

/** Blockierte föderierte Actor-IDs (Ausschluss in Remote-Feeds). */
export async function blockedRemoteActorIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ remoteActorId: channelBlocks.remoteActorId })
    .from(channelBlocks)
    .where(and(eq(channelBlocks.userId, userId), isNotNull(channelBlocks.remoteActorId)))
    .all();
  return rows.map((r) => r.remoteActorId).filter((id): id is string => id !== null);
}

/** Feed-Bedingung: Videos blockierter (lokaler) Kanäle raus. */
export function blockedChannelExclusion(blockedIds: string[]): SQL[] {
  return blockedIds.length > 0 ? [notInArray(videos.channelId, blockedIds)] : [];
}

/** Remote-Feed-Bedingung: Videos blockierter föderierter Actors raus. */
export function blockedRemoteActorExclusion(blockedIds: string[]): SQL[] {
  return blockedIds.length > 0 ? [notInArray(remoteVideos.remoteActorId, blockedIds)] : [];
}

/** Blockierte Kanäle (lokal + föderiert) mit Name/Avatar für die Verwaltung. */
export async function listBlockedChannels(userId: string): Promise<BlockedChannel[]> {
  const localRows = await db
    .select({ channel: channels, createdAt: channelBlocks.createdAt })
    .from(channelBlocks)
    .innerJoin(channels, eq(channelBlocks.channelId, channels.id))
    .where(and(eq(channelBlocks.userId, userId), isNotNull(channelBlocks.channelId)))
    .all();
  const remoteRows = await db
    .select({ actor: remoteActors, createdAt: channelBlocks.createdAt })
    .from(channelBlocks)
    .innerJoin(remoteActors, eq(channelBlocks.remoteActorId, remoteActors.id))
    .where(and(eq(channelBlocks.userId, userId), isNotNull(channelBlocks.remoteActorId)))
    .all();
  const combined: (BlockedChannel & { createdAt: number })[] = [
    ...localRows.map((r) => ({
      kind: 'local' as const,
      id: r.channel.id,
      handle: r.channel.handle,
      name: r.channel.name,
      avatarUrl: mediaUrl(r.channel.avatarPath),
      createdAt: r.createdAt,
    })),
    ...remoteRows.map((r) => ({
      kind: 'remote' as const,
      id: r.actor.id,
      handle: r.actor.handle,
      name: r.actor.name || r.actor.handle,
      avatarUrl: r.actor.avatarUrl,
      createdAt: r.createdAt,
    })),
  ];
  return combined
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ createdAt: _c, ...rest }) => rest);
}

/** Lokalen Kanal blockieren (idempotent) — seine Videos verschwinden aus Feeds/Suche. */
export async function blockChannel(userId: string, channelId: string): Promise<void> {
  const channel = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.id, channelId))
    .get();
  if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  await db
    .insert(channelBlocks)
    .values({ id: uuidv7(), userId, channelId, createdAt: Date.now() })
    .onConflictDoNothing();
}

/** Föderierten Actor blockieren (idempotent). */
export async function blockRemoteActor(userId: string, remoteActorId: string): Promise<void> {
  const actor = await db
    .select({ id: remoteActors.id })
    .from(remoteActors)
    .where(eq(remoteActors.id, remoteActorId))
    .get();
  if (!actor) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  await db
    .insert(channelBlocks)
    .values({ id: uuidv7(), userId, remoteActorId, createdAt: Date.now() })
    .onConflictDoNothing();
}

/** Lokalen Kanal wieder freigeben. */
export async function unblockChannel(userId: string, channelId: string): Promise<void> {
  await db
    .delete(channelBlocks)
    .where(and(eq(channelBlocks.userId, userId), eq(channelBlocks.channelId, channelId)));
}

/** Föderierten Actor wieder freigeben. */
export async function unblockRemoteActor(userId: string, remoteActorId: string): Promise<void> {
  await db
    .delete(channelBlocks)
    .where(and(eq(channelBlocks.userId, userId), eq(channelBlocks.remoteActorId, remoteActorId)));
}
