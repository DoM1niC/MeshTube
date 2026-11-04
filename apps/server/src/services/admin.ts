import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { auditLog, channels, sessions, users, videos } from '../db/schema.js';
import { env } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { deleteMediaDir, deleteMediaFile, mediaUrl, videoMediaUrl } from './media.js';
import { invalidateMediaAccess } from './mediaAccess.js';
import type { DbUser } from './users.js';

// --- Audit-Log ---

export async function audit(
  actor: DbUser,
  action: string,
  target?: { type: string; id: string },
  detail?: string,
): Promise<void> {
  await db.insert(auditLog).values({
    id: uuidv7(),
    actorId: actor.id,
    actorEmail: actor.email,
    action,
    targetType: target?.type ?? null,
    targetId: target?.id ?? null,
    detail: detail?.slice(0, 500) ?? null,
    createdAt: Date.now(),
  });
}

export async function listAuditLog(
  opts: { action?: string; q?: string; limit?: number } = {},
): Promise<(typeof auditLog.$inferSelect)[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const conds = [];
  if (opts.action) conds.push(eq(auditLog.action, opts.action));
  const q = opts.q?.trim().toLowerCase();
  if (q) {
    // Freitext über Actor, Ziel und Detail — case-insensitiv.
    const pattern = `%${q}%`;
    conds.push(
      or(
        like(sql`lower(${auditLog.actorEmail})`, pattern),
        like(sql`lower(coalesce(${auditLog.detail}, ''))`, pattern),
        like(sql`lower(coalesce(${auditLog.targetId}, ''))`, pattern),
        like(sql`lower(coalesce(${auditLog.targetType}, ''))`, pattern),
      ),
    );
  }
  return db
    .select()
    .from(auditLog)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(desc(auditLog.createdAt))
    .limit(limit)
    .all();
}

// Tatsächlich vorhandene Aktionen — füttert das Filter-Dropdown, damit dort nur
// Werte stehen, die es im Log auch wirklich gibt.
export async function listAuditActions(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ action: auditLog.action })
    .from(auditLog)
    .orderBy(asc(auditLog.action))
    .all();
  return rows.map((r) => r.action);
}

// --- Kennzahlen ---

export async function getStats() {
  const count = async (table: typeof users | typeof videos | typeof channels) =>
    (
      await db
        .select({ c: sql<number>`count(*)` })
        .from(table)
        .get()
    )?.c ?? 0;
  const { pendingJobCount } = await import('./transcodeJobs.js');
  const { listRunners } = await import('./runners.js');
  const { countOpenReports } = await import('./reports.js');
  const runnerList = await listRunners();
  return {
    users: await count(users),
    videos: await count(videos),
    channels: await count(channels),
    pendingJobs: await pendingJobCount(),
    runners: runnerList.length,
    // Deaktivierte Runner zählen NICHT als verfügbare Kapazität — sonst meldet
    // die Übersicht „1/1 online", während die Warteschlange stillsteht.
    runnersOnline: runnerList.filter((r) => r.online && !r.disabled).length,
    openReports: await countOpenReports(),
  };
}

// --- Speicher-/Auslastungsstatistik ---

// Belegter Plattenplatz je Video: storage_bytes mit Fallback auf die
// Originalgröße (gleiche Logik wie services/quota.ts + storageUsedSql oben).
const sumBytesSql = sql<number>`coalesce(sum(coalesce(${videos.storageBytes}, ${videos.originalSizeBytes}, 0)), 0)`;

export async function getStorageStats() {
  const totals = await db
    .select({
      totalBytes: sumBytesSql,
      originalBytes: sql<number>`coalesce(sum(coalesce(${videos.originalSizeBytes}, 0)), 0)`,
      videoCount: sql<number>`count(*)`,
      sizedCount: sql<number>`sum(case when ${videos.storageBytes} is not null or ${videos.originalSizeBytes} is not null then 1 else 0 end)`,
    })
    .from(videos)
    .get();

  const groupRow = () => ({ count: sql<number>`count(*)`, bytes: sumBytesSql });

  const byStatus = await db
    .select({ key: videos.status, ...groupRow() })
    .from(videos)
    .groupBy(videos.status)
    .all();

  const byType = await db
    .select({ isShort: videos.isShort, ...groupRow() })
    .from(videos)
    .groupBy(videos.isShort)
    .all();

  // Effektive Sichtbarkeit = die restriktivere aus Video- und Kanal-Ebene.
  // channels.audience deckelt ALLE Videos des Kanals (services/channelAccess.ts);
  // ohne diese Verrechnung landen die Videos eines „Nur registrierte Nutzer"-
  // Kanals in der Statistik als „Öffentlich", obwohl sie kein Gast je sieht.
  // Rangfolge: public < unlisted < registered < circle < private.
  const effectiveVisibilitySql = sql<string>`case
    when ${channels.audience} = 'private' or ${videos.visibility} = 'private' then 'private'
    when ${channels.audience} = 'circle' or ${videos.visibility} = 'circle' then 'circle'
    when ${channels.audience} = 'registered' then 'registered'
    else ${videos.visibility}
  end`;
  const byVisibility = await db
    .select({ key: effectiveVisibilitySql, ...groupRow() })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .groupBy(effectiveVisibilitySql)
    .orderBy(desc(sumBytesSql))
    .all();

  const topChannelRows = await db
    .select({
      id: channels.id,
      name: channels.name,
      handle: channels.handle,
      avatarPath: channels.avatarPath,
      count: sql<number>`count(${videos.id})`,
      bytes: sumBytesSql,
    })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .groupBy(channels.id)
    .orderBy(desc(sumBytesSql))
    .limit(10)
    .all();
  const topChannels = topChannelRows.map(({ avatarPath, ...c }) => ({
    ...c,
    avatarUrl: mediaUrl(avatarPath),
  }));

  const topUserRows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
      quotaBytes: users.videoQuotaBytes,
      bytes: sumBytesSql,
    })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .innerJoin(users, eq(channels.userId, users.id))
    .groupBy(users.id)
    .orderBy(desc(sumBytesSql))
    .limit(10)
    .all();
  const topUsers = topUserRows.map(({ avatarPath, ...u }) => ({
    ...u,
    avatarUrl: mediaUrl(avatarPath),
  }));

  // Datenträger, auf dem MEDIA_DIR liegt (statfs; kann bei exotischen FS scheitern).
  let disk: { total: number; available: number; used: number } | null = null;
  try {
    const { statfs } = await import('node:fs/promises');
    const s = await statfs(env.MEDIA_DIR);
    const bsize = Number(s.bsize);
    const total = Number(s.blocks) * bsize;
    const available = Number(s.bavail) * bsize;
    disk = { total, available, used: Math.max(0, total - available) };
  } catch {
    /* statfs nicht verfügbar (exotisches FS) → Übersicht ohne Datenträgerinfo */
  }

  return {
    totals: {
      totalBytes: totals?.totalBytes ?? 0,
      originalBytes: totals?.originalBytes ?? 0,
      videoCount: totals?.videoCount ?? 0,
      sizedCount: totals?.sizedCount ?? 0,
    },
    byStatus,
    byType: byType.map((r) => ({
      key: r.isShort ? ('short' as const) : ('video' as const),
      count: r.count,
      bytes: r.bytes,
    })),
    byVisibility,
    topChannels,
    topUsers,
    disk,
  };
}

// --- Nutzerverwaltung ---

// Belegter Speicher eines Nutzers (alle Videos seiner Kanäle): storage_bytes
// mit Fallback auf die Originalgröße — gleiche Logik wie services/quota.ts.
// users.id als Literal: Drizzle rendert ${users.id} in Selects ohne Join
// unqualifiziert ("id"), was im Subquery mehrdeutig wäre.
const storageUsedSql = sql<number>`(select coalesce(sum(coalesce(v.storage_bytes, v.original_size_bytes, 0)), 0) from videos v join channels c on v.channel_id = c.id where c.user_id = users.id)`;

function userSortColumn(sort?: string) {
  switch (sort) {
    case 'displayName':
      return users.displayName;
    case 'email':
      return users.email;
    case 'role':
      return users.role;
    case 'quota':
      return users.videoQuotaBytes;
    case 'storage':
      return storageUsedSql;
    default:
      return users.createdAt;
  }
}

export async function listUsers(
  opts: { q?: string; sort?: string; dir?: 'asc' | 'desc'; offset?: number; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const order = opts.dir === 'asc' ? asc : desc;
  const where = opts.q
    ? or(
        like(users.email, `%${opts.q.replace(/[%_]/g, '')}%`),
        like(users.displayName, `%${opts.q.replace(/[%_]/g, '')}%`),
      )
    : undefined;

  const rows = await db
    .select({ user: users, storageUsedBytes: storageUsedSql })
    .from(users)
    .where(where)
    // id (UUIDv7) als stabiler Tie-Breaker bei gleichen Sortierwerten
    .orderBy(order(userSortColumn(opts.sort)), desc(users.id))
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  return {
    items: page.map(({ user: u, storageUsedBytes }) => ({
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      avatarUrl: mediaUrl(u.avatarPath),
      role: u.role,
      authProvider: u.authProvider,
      banned: u.bannedAt !== null,
      canLivestream: u.canLivestream,
      videoQuotaBytes: u.videoQuotaBytes,
      videoQuotaDailyBytes: u.videoQuotaDailyBytes,
      storageUsedBytes,
      createdAt: u.createdAt,
    })),
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}

function assertNotSelf(actor: DbUser, userId: string) {
  if (actor.id === userId) {
    throw new ApiError(400, 'CANNOT_MODIFY_SELF', 'Du kannst dich nicht selbst verwalten.');
  }
}

export async function setUserRole(
  actor: DbUser,
  userId: string,
  role: 'admin' | 'moderator' | 'user',
): Promise<void> {
  assertNotSelf(actor, userId);
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  // Rollenwechsel ändert die Sichtbarkeitsrechte → Medien-Token entwerten
  await db
    .update(users)
    .set({ role, mediaEpoch: sql`${users.mediaEpoch} + 1` })
    .where(eq(users.id, userId));
  // Der Epoch-Bump allein greift nicht sofort: mediaAccess cached den Nutzer
  // 30 s und die Zugriffsentscheidung 60 s.
  invalidateMediaAccess();
  await audit(actor, 'user.role', { type: 'user', id: userId }, `${user.email} → ${role}`);
}

// Kontingente (Bytes; -1 = unbegrenzt) — nur Admins (Route erzwingt das).
export async function setUserQuota(
  actor: DbUser,
  userId: string,
  patch: { videoQuotaBytes?: number; videoQuotaDailyBytes?: number },
): Promise<void> {
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  await db.update(users).set(patch).where(eq(users.id, userId));
  const parts = [];
  if (patch.videoQuotaBytes !== undefined) parts.push(`Kontingent → ${patch.videoQuotaBytes}`);
  if (patch.videoQuotaDailyBytes !== undefined)
    parts.push(`Tageslimit → ${patch.videoQuotaDailyBytes}`);
  await audit(
    actor,
    'user.quota',
    { type: 'user', id: userId },
    `${user.email}: ${parts.join(', ')}`,
  );
}

export async function setUserBanned(actor: DbUser, userId: string, banned: boolean): Promise<void> {
  assertNotSelf(actor, userId);
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  if (banned && user.role === 'admin') {
    throw new ApiError(400, 'CANNOT_BAN_ADMIN', 'Admins können nicht gesperrt werden.');
  }
  // Moderatoren untereinander: nur Admins dürfen Moderatoren sperren
  if (banned && user.role === 'moderator' && actor.role !== 'admin') {
    throw new ApiError(
      403,
      'CANNOT_BAN_MODERATOR',
      'Moderatoren können nur von Admins gesperrt werden.',
    );
  }
  await db
    .update(users)
    .set({ bannedAt: banned ? Date.now() : null, mediaEpoch: sql`${users.mediaEpoch} + 1` })
    .where(eq(users.id, userId));
  // Ohne das Verwerfen liefe der Zugriff trotz Sperre bis zu 60 s weiter
  // (Nutzer-Cache 30 s, Zugriffs-Cache 60 s in services/mediaAccess.ts).
  invalidateMediaAccess();
  if (banned) {
    // alle Sessions sofort invalidieren
    await db.delete(sessions).where(eq(sessions.userId, userId));
    // Laufende Live-Wiedergaben geschützter Streams hängen nicht an der
    // Session, sondern an MediaMTX — dort einzeln nachprüfen und trennen.
    const { revokeLiveReadersEverywhere } = await import('./liveRevocation.js');
    void revokeLiveReadersEverywhere().catch(() => {});
  }
  await audit(actor, banned ? 'user.ban' : 'user.unban', { type: 'user', id: userId }, user.email);
}

// Livestreaming-Freigabe für einen Nutzer (relevant bei livestreamPermission='selected')
export async function setUserCanLivestream(
  actor: DbUser,
  userId: string,
  canLivestream: boolean,
): Promise<void> {
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  await db.update(users).set({ canLivestream }).where(eq(users.id, userId));
  await audit(
    actor,
    canLivestream ? 'user.livestream.grant' : 'user.livestream.revoke',
    { type: 'user', id: userId },
    user.email,
  );
}

export async function deleteUser(actor: DbUser, userId: string): Promise<void> {
  assertNotSelf(actor, userId);
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');

  // Mediendateien aller Videos + Kanäle entfernen (DB-Rows löscht die Cascade)
  const userChannels = await db.select().from(channels).where(eq(channels.userId, userId)).all();
  for (const channel of userChannels) {
    const channelVideos = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.channelId, channel.id))
      .all();
    for (const video of channelVideos) await deleteMediaDir(`videos/${video.id}`);
    await deleteMediaFile(channel.avatarPath);
    await deleteMediaFile(channel.bannerPath);
  }
  await deleteMediaFile(user.avatarPath);
  await db.delete(users).where(eq(users.id, userId));
  // Live-Wiedergaben des gelöschten Kontos in geschützten Streams trennen
  const { revokeLiveReadersEverywhere } = await import('./liveRevocation.js');
  void revokeLiveReadersEverywhere().catch(() => {});
  await audit(actor, 'user.delete', { type: 'user', id: userId }, user.email);
}

// --- Video-Moderation ---

function adminVideoSortColumn(sort?: string) {
  switch (sort) {
    case 'title':
      return videos.title;
    case 'status':
      return videos.status;
    case 'visibility':
      return videos.visibility;
    case 'channel':
      return channels.name;
    default:
      return videos.createdAt;
  }
}

export async function listAllVideos(opts: {
  status?: string;
  q?: string;
  sort?: string;
  dir?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}) {
  const limit = Math.min(opts.limit ?? 50, 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const order = opts.dir === 'asc' ? asc : desc;
  const conditions = [];
  if (opts.status) {
    conditions.push(eq(videos.status, opts.status as (typeof videos.$inferSelect)['status']));
  }
  if (opts.q) conditions.push(like(videos.title, `%${opts.q.replace(/[%_]/g, '')}%`));

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(order(adminVideoSortColumn(opts.sort)), desc(videos.id))
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  return {
    items: await Promise.all(
      page.map(async ({ video, channel }) => ({
        id: video.id,
        title: video.title,
        status: video.status,
        visibility: video.visibility,
        isShort: video.isShort,
        thumbnailUrl: await videoMediaUrl(video.thumbnailPath, video.id),
        importedFrom: video.importedFrom,
        createdAt: video.createdAt,
        channel: { id: channel.id, handle: channel.handle, name: channel.name },
      })),
    ),
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}

// --- Kanal-Moderation ---

export async function setChannelBanned(
  actor: DbUser,
  channelId: string,
  banned: boolean,
): Promise<void> {
  const channel = await db.select().from(channels).where(eq(channels.id, channelId)).get();
  if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
  await db
    .update(channels)
    .set({ bannedAt: banned ? Date.now() : null })
    .where(eq(channels.id, channelId));
  if (banned) {
    // Ein gesperrter Kanal sendet nicht weiter: Publish und Wiedergabe prüft
    // MediaMTX nur beim Verbindungsaufbau — ohne das liefe ein laufender
    // Stream samt Zuschauern einfach weiter.
    const { killStream } = await import('./liveStreams.js');
    await killStream({ ...channel, bannedAt: Date.now() }).catch(() => {});
  }
  await audit(
    actor,
    banned ? 'channel.ban' : 'channel.unban',
    { type: 'channel', id: channelId },
    channel.handle,
  );
}

export async function listAllChannels(
  opts: { q?: string; sort?: string; dir?: 'asc' | 'desc'; offset?: number; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const order = opts.dir === 'asc' ? asc : desc;
  const videoCountSql = sql<number>`(select count(*) from videos where videos.channel_id = ${channels.id})`;
  const syncedSql = sql<number>`(select count(*) from channel_syncs cs where cs.channel_id = ${channels.id} and cs.enabled = 1)`;
  const sortTarget =
    opts.sort === 'name'
      ? channels.name
      : opts.sort === 'owner'
        ? users.email
        : opts.sort === 'videoCount'
          ? videoCountSql
          : channels.createdAt;
  const where = opts.q
    ? or(
        like(channels.handle, `%${opts.q.replace(/[%_]/g, '')}%`),
        like(channels.name, `%${opts.q.replace(/[%_]/g, '')}%`),
      )
    : undefined;

  const rows = await db
    .select({
      channel: channels,
      owner: { email: users.email, displayName: users.displayName },
      videoCount: videoCountSql,
      synced: syncedSql,
    })
    .from(channels)
    .innerJoin(users, eq(channels.userId, users.id))
    .where(where)
    .orderBy(order(sortTarget), desc(channels.id))
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  return {
    items: page.map(({ channel, owner, videoCount, synced }) => ({
      id: channel.id,
      handle: channel.handle,
      name: channel.name,
      avatarUrl: mediaUrl(channel.avatarPath),
      isDefault: channel.isDefault,
      banned: channel.bannedAt !== null,
      synced: synced > 0,
      owner,
      videoCount,
      createdAt: channel.createdAt,
    })),
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}
