import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import {
  channelLinksSchema,
  type ChannelEditor,
  type ChannelLink,
  type CreateChannelRequest,
  type PublicChannel,
  type UpdateChannelRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channelEditors,
  channelFollowers,
  channelImportJobs,
  channels,
  follows,
  remoteActors,
  users,
  videos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { isChannelLive } from '../lib/liveState.js';
import { currentApiToken } from '../lib/requestContext.js';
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
    audience: channel.audience,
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
// Der Handle wird aus dem Benutzernamen abgeleitet (das @handle passt so zum
// Login-Namen); der Kanal-NAME bleibt der Anzeigename. handleBase-Fallback für
// Alt-Konten ohne username (Selbstheilung) auf den Anzeigenamen.
export async function createDefaultChannel(
  tx: Tx,
  userId: string,
  displayName: string,
  handleBase: string = displayName,
): Promise<void> {
  const handle = await findFreeHandle(tx, slugifyHandle(handleBase));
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
    await createDefaultChannel(tx, user.id, user.displayName, user.username ?? user.displayName);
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
    throw new ApiError(403, 'CHANNEL_LIMIT', 'Maximal {max} Kanäle pro Nutzer.', {
      max: settings.maxChannelsPerUser,
    });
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

// „Meine Kanäle": eigene (Inhaber) + geteilte (Bearbeiter), mit Rollen-Flag.
export async function listUserChannels(
  userId: string,
): Promise<Array<{ channel: DbChannel; isOwner: boolean }>> {
  const owned = await db.select().from(channels).where(eq(channels.userId, userId)).all();
  const ownedIds = new Set(owned.map((c) => c.id));
  const editing = await db
    .select({ channel: channels })
    .from(channelEditors)
    .innerJoin(channels, eq(channelEditors.channelId, channels.id))
    .where(eq(channelEditors.userId, userId))
    .all();
  return [
    ...owned.map((channel) => ({ channel, isOwner: true })),
    ...editing
      .filter(({ channel }) => !ownedIds.has(channel.id))
      .map(({ channel }) => ({ channel, isOwner: false })),
  ];
}

// Inhaber-Level: Inhaber ODER Admin — für Löschen, Übertragen, Bearbeiter-Verwaltung.
export function assertChannelOwner(channel: DbChannel | undefined, user: DbUser): DbChannel {
  if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  if (channel.userId !== user.id && user.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf diesen Kanal.');
  }
  return channel;
}

/**
 * Kanal-Einschränkung eines API-Tokens durchsetzen.
 *
 * Bewusst HIER statt in jeder Route: `assertChannelEditor` ist das gemeinsame
 * Nadelöhr aller kanalgebundenen Schreibaktionen (Upload, Video-Bearbeitung,
 * Live, Moderatoren). Läge die Prüfung in den Routen, wäre sie beim nächsten
 * neuen Endpunkt vergessen — und die Einschränkung genau dort wirkungslos.
 */
function assertTokenMayUseChannel(channelId: string): void {
  const token = currentApiToken();
  if (!token || token.channelIds === null) return;
  if (!token.channelIds.includes(channelId)) {
    throw new ApiError(403, 'CHANNEL_NOT_IN_TOKEN', 'Dieser Token gilt nicht für diesen Kanal.');
  }
}

// Bearbeiter-Level: Inhaber ODER Bearbeiter ODER Admin — für Inhaltsaktionen
// (Upload, Video-/Kanal-Bearbeitung, Live).
export async function assertChannelEditor(
  channel: DbChannel | undefined,
  user: DbUser,
): Promise<DbChannel> {
  if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  assertTokenMayUseChannel(channel.id);
  if (channel.userId === user.id || user.role === 'admin') return channel;
  const editor = await db
    .select({ userId: channelEditors.userId })
    .from(channelEditors)
    .where(and(eq(channelEditors.channelId, channel.id), eq(channelEditors.userId, user.id)))
    .get();
  if (!editor) throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf diesen Kanal.');
  return channel;
}

export async function isChannelEditor(channelId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: channelEditors.userId })
    .from(channelEditors)
    .where(and(eq(channelEditors.channelId, channelId), eq(channelEditors.userId, userId)))
    .get();
  return row !== undefined;
}

// ── Bearbeiter-Verwaltung (nur Inhaber/Admin) ────────────────────────────

export async function listChannelEditors(channelId: string): Promise<ChannelEditor[]> {
  const rows = await db
    .select({ user: users, since: channelEditors.createdAt })
    .from(channelEditors)
    .innerJoin(users, eq(channelEditors.userId, users.id))
    .where(eq(channelEditors.channelId, channelId))
    .all();
  return rows.map(({ user, since }) => ({
    userId: user.id,
    displayName: user.displayName,
    avatarUrl: mediaUrl(user.avatarPath),
    since,
  }));
}

export async function addChannelEditor(channel: DbChannel, targetUserId: string): Promise<void> {
  if (targetUserId === channel.userId) {
    throw new ApiError(400, 'ALREADY_OWNER', 'Der Inhaber ist bereits berechtigt.');
  }
  await db
    .insert(channelEditors)
    .values({ channelId: channel.id, userId: targetUserId, createdAt: Date.now() })
    .onConflictDoNothing();
}

export async function removeChannelEditor(channelId: string, targetUserId: string): Promise<void> {
  await db
    .delete(channelEditors)
    .where(and(eq(channelEditors.channelId, channelId), eq(channelEditors.userId, targetUserId)));
}

// Kanal an einen anderen Nutzer übertragen (nur Inhaber/Admin). Der Standard-
// Kanal ist ans Konto gebunden und nicht übertragbar. Ein bisheriger Bearbeiter,
// der neuer Inhaber wird, verliert seinen Bearbeiter-Eintrag (er ist jetzt Inhaber).
export async function transferChannel(channel: DbChannel, newOwnerId: string): Promise<void> {
  if (channel.isDefault) {
    throw new ApiError(400, 'CANNOT_TRANSFER_DEFAULT', 'Der Standard-Kanal ist nicht übertragbar.');
  }
  if (newOwnerId === channel.userId) {
    throw new ApiError(400, 'ALREADY_OWNER', 'Dieser Nutzer ist bereits Inhaber.');
  }
  await db
    .delete(channelEditors)
    .where(and(eq(channelEditors.channelId, channel.id), eq(channelEditors.userId, newOwnerId)));
  await db.update(channels).set({ userId: newOwnerId }).where(eq(channels.id, channel.id));
}

export async function updateChannel(
  user: DbUser,
  channelId: string,
  patch: UpdateChannelRequest,
): Promise<DbChannel> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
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
  // Kanal-Sichtbarkeit betrifft ALLE Videos des Kanals → /media-Wächter-Cache leeren
  if (patch.audience !== undefined && patch.audience !== channel.audience) {
    const { invalidateMediaAccess } = await import('./mediaAccess.js');
    invalidateMediaAccess();
    // … und einen laufenden Livestream: dort schauen die Zuschauer über
    // MediaMTX-Sessions zu, die der Cache nie wieder fragt.
    const { scheduleLiveRevocation } = await import('./liveRevocation.js');
    scheduleLiveRevocation(channel.id);
  }
  if (patch.name && patch.name !== channel.name) {
    // Kanalname steckt im Such-Index aller Videos des Kanals
    const { reindexChannelVideos } = await import('./search.js');
    await reindexChannelVideos(channel.id).catch(() => {});
  }
  const updated = (await findChannelById(channel.id))!;
  // Aktualisierten Actor an Follower-Instanzen pushen (Name/Beschreibung/Handle)
  const { federateChannelUpdate } = await import('./federation.js');
  await federateChannelUpdate(updated).catch(() => {});
  return updated;
}

// Manueller Re-Push des aktuellen Actors an alle Follower-Instanzen (Studio-Button
// „Jetzt föderieren") — nützlich, wenn seit dem letzten Edit nichts gepusht wurde.
export async function refederateChannel(
  user: DbUser,
  channelId: string,
): Promise<{ delivered: number; videos: number; totalVideos: number }> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  const settings = await getSettings();
  if (!settings.federationEnabled) {
    throw new ApiError(
      400,
      'FEDERATION_DISABLED',
      'Föderation ist auf dieser Instanz deaktiviert.',
    );
  }
  const { federateChannelUpdate, federateVideo } = await import('./federation.js');
  const delivered = await federateChannelUpdate(channel);

  // Auch die Videos neu ausliefern: Remote-Instanzen aktualisieren die
  // Metadaten eines bekannten Videos NUR bei einem Update — ein Announce
  // genügt nicht. Ohne das behalten sie z. B. eine alte commentsPolicy für
  // immer. Gedeckelt auf die neuesten 50, nebenläufig (die Antwort soll nicht
  // auf eine lahme Gegenstelle warten).
  // Deckel großzügig: bei 50 blieben auf einem Kanal mit 73 Videos die 23
  // ältesten für immer auf dem Stand des Erstimports — genau die, bei denen
  // niemand mehr auf die Idee kommt, sie einzeln zu bearbeiten.
  const REFEDERATE_LIMIT = 200;
  const recent = await db
    .select()
    .from(videos)
    .where(and(eq(videos.channelId, channel.id), eq(videos.visibility, 'public')))
    .orderBy(desc(videos.publishedAt))
    .limit(REFEDERATE_LIMIT)
    .all();
  // Änderungsmarke anheben, BEVOR das Objekt gebaut wird: die Gegenstelle
  // vergleicht `updated` mit ihrer Kopie und verwirft ein Update, das nicht
  // neuer ist. Ohne diese Zeile bliebe „Jetzt föderieren" wirkungslos.
  const now = Date.now();
  if (recent.length > 0) {
    await db
      .update(videos)
      .set({ updatedAt: now })
      .where(
        inArray(
          videos.id,
          recent.map((v) => v.id),
        ),
      );
  }
  void (async () => {
    for (const video of recent) {
      await federateVideo({ ...video, updatedAt: now }, channel, 'Update').catch(() => {});
    }
    // Bestehende Likes nachreichen: PeerTube zählt sie NUR aus Activities, die
    // Zahlen im Video-Objekt ignoriert es beim Update. Ohne das bleiben alle
    // Reaktionen von vor der Aktivierung drüben für immer unsichtbar.
    const { federateExistingReactions } = await import('./federatedEngagement.js');
    await federateExistingReactions(recent.map((v) => v.id)).catch(() => {});
  })();

  // Gedeckelt? Dann steht in der Antwort, wie viele Videos der Kanal insgesamt
  // hat — sonst sieht niemand, dass ein Rest zurückblieb.
  const totalRow = await db
    .select({ n: sql<number>`count(*)` })
    .from(videos)
    .where(and(eq(videos.channelId, channel.id), eq(videos.visibility, 'public')))
    .get();

  return { delivered, videos: recent.length, totalVideos: Number(totalRow?.n ?? recent.length) };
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
  // Sync-Jobs, die auf diesen Kanal zeigen, zuerst entfernen — die
  // target_channel_id-FK ist in der DB als NO ACTION angelegt und würde das
  // Löschen sonst blockieren. (channel_syncs hängt an ON DELETE cascade.)
  await db.delete(channelImportJobs).where(eq(channelImportJobs.targetChannelId, channel.id));
  await db.delete(channels).where(eq(channels.id, channel.id));
}

export async function setChannelImage(
  user: DbUser,
  channelId: string,
  kind: 'avatar' | 'banner',
  imageData: Buffer,
): Promise<string> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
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
  // Avatar/Banner-Wechsel sofort an Follower-Instanzen pushen
  const updated = await findChannelById(channel.id);
  if (updated) {
    const { federateChannelUpdate } = await import('./federation.js');
    await federateChannelUpdate(updated).catch(() => {});
  }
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

// ── Abonnenten-Liste (Studio) ────────────────────────────────────────────
// Wer folgt meinen Kanälen? Lokale Abonnenten und föderierte Follower in EINER
// Liste, neueste zuerst. Sichtbar nur für Inhaber/Bearbeiter (und Admins) —
// nach außen bleibt die Follower-Collection bewusst leer (siehe /ap/…/followers).

export interface ChannelSubscriber {
  /** Stabile ID für Svelte-Keys: user-<id> bzw. actor-<id> */
  id: string;
  kind: 'local' | 'remote';
  name: string;
  /** @handle (lokal) bzw. name@domain (föderiert) — null, wenn unbekannt */
  handle: string | null;
  avatarUrl: string | null;
  /** Profil-Link: lokale Kanalseite bzw. Actor-URI der fremden Instanz */
  profileUrl: string | null;
  /** Instanz eines föderierten Abonnenten (sonst null) */
  domain: string | null;
  channel: { id: string; handle: string; name: string };
  subscribedAt: number;
}

interface SubscriberRow {
  kind: 'local' | 'remote';
  name: string;
  handle: string | null;
  avatarPath: string | null;
  avatarUrl: string | null;
  actorUri: string | null;
  domain: string | null;
  refId: string;
  channelId: string;
  channelHandle: string;
  channelName: string;
  createdAt: number;
}

export async function listChannelSubscribers(
  user: DbUser,
  opts: { q?: string; cursor?: number; limit?: number; channelId?: string } = {},
): Promise<{ items: ChannelSubscriber[]; nextCursor: number | null; total: number }> {
  const limit = Math.min(opts.limit ?? 30, 100);
  const offset = Math.max(opts.cursor ?? 0, 0);

  // Kanäle, die der Nutzer verwaltet (Inhaber oder Bearbeiter); optional einer davon
  const manageable = (await listUserChannels(user.id)).map(({ channel }) => channel);
  const scoped = opts.channelId ? manageable.filter((c) => c.id === opts.channelId) : manageable;
  if (scoped.length === 0) return { items: [], nextCursor: null, total: 0 };
  const byId = new Map(scoped.map((c) => [c.id, c]));
  const channelIds = scoped.map((c) => c.id);

  // Beide Quellen laden und in TS zusammenführen: Follower-Listen sind auch auf
  // großen Instanzen überschaubar, und ein UNION über zwei völlig verschiedene
  // Tabellen wäre hier nur schwerer zu lesen.
  const localRows = await db
    .select({
      subscriber: users,
      channelId: follows.channelId,
      createdAt: follows.createdAt,
      // Standard-Kanal des Abonnenten → Link auf sein Profil (kann fehlen)
      profileHandle: sql<
        string | null
      >`(select handle from channels where channels.user_id = ${users.id} and channels.is_default = 1)`,
      // Bild bevorzugt vom Kanal: viele Konten haben nur dort eins, und der
      // Name daneben verlinkt ebenfalls auf die Kanalseite.
      channelAvatar: sql<
        string | null
      >`(select avatar_path from channels where channels.user_id = ${users.id} and channels.is_default = 1)`,
    })
    .from(follows)
    .innerJoin(users, eq(follows.userId, users.id))
    .where(and(inArray(follows.channelId, channelIds), isNotNull(follows.channelId)))
    .all();

  const remoteRows = await db
    .select({
      actor: remoteActors,
      channelId: channelFollowers.channelId,
      createdAt: channelFollowers.createdAt,
    })
    .from(channelFollowers)
    .innerJoin(remoteActors, eq(channelFollowers.remoteActorId, remoteActors.id))
    .where(inArray(channelFollowers.channelId, channelIds))
    .all();

  const rows: SubscriberRow[] = [
    ...localRows.map((r) => ({
      kind: 'local' as const,
      name: r.subscriber.displayName,
      handle: r.profileHandle ? `@${r.profileHandle}` : null,
      avatarPath: r.channelAvatar ?? r.subscriber.avatarPath,
      avatarUrl: null,
      actorUri: null,
      domain: null,
      refId: `user-${r.subscriber.id}`,
      channelId: r.channelId!,
      channelHandle: byId.get(r.channelId!)?.handle ?? '',
      channelName: byId.get(r.channelId!)?.name ?? '',
      createdAt: r.createdAt,
    })),
    ...remoteRows.map((r) => ({
      kind: 'remote' as const,
      name: r.actor.name || r.actor.handle,
      handle: r.actor.handle,
      avatarPath: null,
      avatarUrl: r.actor.avatarUrl,
      actorUri: r.actor.uri,
      domain: r.actor.domain,
      refId: `actor-${r.actor.id}`,
      channelId: r.channelId,
      channelHandle: byId.get(r.channelId)?.handle ?? '',
      channelName: byId.get(r.channelId)?.name ?? '',
      createdAt: r.createdAt,
    })),
  ];

  const needle = opts.q?.trim().toLowerCase();
  const filtered = needle
    ? rows.filter(
        (r) =>
          r.name.toLowerCase().includes(needle) ||
          (r.handle ?? '').toLowerCase().includes(needle) ||
          r.channelName.toLowerCase().includes(needle),
      )
    : rows;
  filtered.sort((a, b) => b.createdAt - a.createdAt);

  const page = filtered.slice(offset, offset + limit);
  return {
    items: page.map((r) => ({
      id: `${r.refId}-${r.channelId}`,
      kind: r.kind,
      name: r.name,
      handle: r.handle,
      avatarUrl: r.kind === 'local' ? mediaUrl(r.avatarPath) : r.avatarUrl,
      profileUrl: r.kind === 'local' ? (r.handle ? `/channel/${r.handle}` : null) : r.actorUri,
      domain: r.domain,
      channel: { id: r.channelId, handle: r.channelHandle, name: r.channelName },
      subscribedAt: r.createdAt,
    })),
    nextCursor: offset + page.length < filtered.length ? offset + limit : null,
    total: filtered.length,
  };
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
