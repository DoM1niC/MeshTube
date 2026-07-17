import { and, asc, desc, eq, gt, inArray, isNull, like, lt, lte, ne, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { CreateVideoRequest, PublicVideo, UpdateVideoRequest } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, tags, videos, videoTags } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { isChannelLive } from '../lib/liveState.js';
import { categoryExists, categoryRefFor, findCategoryBySlug } from './categories.js';
import { assertChannelOwner, findChannelById, type DbChannel } from './channels.js';
import { deleteMediaDir, deleteMediaFile, mediaUrl, processImage, saveMediaFile } from './media.js';
import { reindexVideo, removeFromIndex } from './search.js';
import type { DbUser } from './users.js';

export type DbVideo = typeof videos.$inferSelect;

export function normalizeTag(raw: string): string | null {
  const tag = raw.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, ' ').trim();
  if (!tag || tag.length > 30) return null;
  return tag;
}

// Globale Tag-Vorschläge: bereits verwendete Tags, nach Nutzung sortiert.
export async function suggestTags(query: string): Promise<string[]> {
  const q = query.trim().toLowerCase().replace(/[%_]/g, '');
  if (!q) return [];
  const usage = sql<number>`count(${videoTags.videoId})`;
  const rows = await db
    .select({ name: tags.name })
    .from(tags)
    .leftJoin(videoTags, eq(videoTags.tagId, tags.id))
    .where(like(tags.name, `${q}%`))
    .groupBy(tags.id)
    .orderBy(desc(usage))
    .limit(10)
    .all();
  return rows.map((r) => r.name);
}

export async function getVideoTags(videoId: string): Promise<string[]> {
  const rows = await db
    .select({ name: tags.name })
    .from(videoTags)
    .innerJoin(tags, eq(videoTags.tagId, tags.id))
    .where(eq(videoTags.videoId, videoId))
    .all();
  return rows.map((r) => r.name).sort();
}

export async function setVideoTags(videoId: string, rawTags: string[]): Promise<string[]> {
  const normalized = [...new Set(rawTags.map(normalizeTag).filter((t): t is string => t !== null))];
  if (normalized.length > 10) {
    throw new ApiError(400, 'TOO_MANY_TAGS', 'Maximal 10 Tags pro Video.');
  }
  await db.transaction(async (tx) => {
    await tx.delete(videoTags).where(eq(videoTags.videoId, videoId));
    for (const name of normalized) {
      let tag = await tx.select().from(tags).where(eq(tags.name, name)).get();
      if (!tag) {
        tag = { id: uuidv7(), name };
        await tx.insert(tags).values(tag);
      }
      await tx.insert(videoTags).values({ videoId, tagId: tag.id });
    }
  });
  return normalized.sort();
}

export async function toPublicVideo(video: DbVideo, channel?: DbChannel): Promise<PublicVideo> {
  const ch = channel ?? (await findChannelById(video.channelId))!;
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    visibility: video.visibility,
    status: video.status,
    isShort: video.isShort,
    durationSeconds: video.durationSeconds,
    thumbnailUrl: mediaUrl(video.thumbnailPath),
    // animiertes Hover-Preview (vom Runner erzeugt)
    previewUrl:
      video.status === 'ready' ? mediaUrl(`videos/${video.id}/thumbs/preview.webp`) : null,
    hlsUrl: video.status === 'ready' ? mediaUrl(video.hlsPath) : null,
    views: video.views,
    likes: video.likesCount,
    dislikes: video.dislikesCount,
    commentsCount: video.commentsCount,
    createdAt: video.createdAt,
    publishedAt: video.publishedAt,
    tags: await getVideoTags(video.id),
    category: await categoryRefFor(video.categoryId),
    channel: {
      id: ch.id,
      handle: ch.handle,
      name: ch.name,
      avatarUrl: mediaUrl(ch.avatarPath),
      live: isChannelLive(ch.id),
    },
  };
}

export async function findVideoById(id: string): Promise<DbVideo | undefined> {
  return db.select().from(videos).where(eq(videos.id, id)).get();
}

async function assertVideoOwner(
  videoId: string,
  user: DbUser,
): Promise<{ video: DbVideo; channel: DbChannel }> {
  const video = await findVideoById(videoId);
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  const channel = assertChannelOwner(await findChannelById(video.channelId), user);
  return { video, channel };
}

export async function createVideoDraft(user: DbUser, input: CreateVideoRequest): Promise<DbVideo> {
  const channel = assertChannelOwner(await findChannelById(input.channelId), user);
  const title =
    input.title ?? (input.filename.replace(/\.[^.]+$/, '').slice(0, 120) || 'Neues Video');
  const video: typeof videos.$inferInsert = {
    id: uuidv7(),
    channelId: channel.id,
    title,
    status: 'uploading',
    createdAt: Date.now(),
  };
  await db.insert(videos).values(video);
  await reindexVideo(video.id);
  return (await findVideoById(video.id))!;
}

// Import-Entwurf: Video wartet auf den Runner, der Quelle + Metadaten via yt-dlp holt.
export async function createImportDraft(
  user: DbUser,
  channelId: string,
  sourceUrl: string,
): Promise<DbVideo> {
  const channel = assertChannelOwner(await findChannelById(channelId), user);
  const video: typeof videos.$inferInsert = {
    id: uuidv7(),
    channelId: channel.id,
    title: `Import: ${new URL(sourceUrl).hostname}`,
    status: 'queued',
    importedFrom: sourceUrl,
    createdAt: Date.now(),
  };
  await db.insert(videos).values(video);
  const { createImportJob } = await import('./transcodeJobs.js');
  await createImportJob(video.id, sourceUrl);
  await reindexVideo(video.id);
  return (await findVideoById(video.id))!;
}

// Sichtbarkeitsregeln: Owner/Admin sehen alles; andere nur ready-Videos,
// private nie (404, um Existenz nicht zu verraten). Geplante Videos
// (publishedAt in der Zukunft) sind bis dahin wie privat.
export async function getVideoForViewer(id: string, viewer: DbUser | null): Promise<PublicVideo> {
  const video = await findVideoById(id);
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  const channel = (await findChannelById(video.channelId))!;
  const isOwner = viewer !== null && (channel.userId === viewer.id || viewer.role === 'admin');
  if (!isOwner) {
    const scheduled = video.publishedAt !== null && video.publishedAt > Date.now();
    if (
      video.visibility === 'private' ||
      video.status !== 'ready' ||
      scheduled ||
      channel.bannedAt !== null
    ) {
      throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
    }
  }
  return toPublicVideo(video, channel);
}

export async function updateVideo(
  user: DbUser,
  videoId: string,
  patch: UpdateVideoRequest,
): Promise<PublicVideo> {
  const { video, channel } = await assertVideoOwner(videoId, user);
  const { tags: newTags, channelId: targetChannelId, ...fields } = patch;

  // Kategorie muss existieren (null = ohne Kategorie ist erlaubt)
  if (fields.categoryId != null && !(await categoryExists(fields.categoryId))) {
    throw new ApiError(400, 'INVALID_CATEGORY', 'Unbekannte Kategorie.');
  }

  // Video auf einen anderen Kanal verschieben — für normale Nutzer nur zwischen
  // Kanälen desselben Kontos. Admins dürfen auf JEDEN Kanal verschieben (echter
  // Besitzerwechsel, Moderations-Werkzeug).
  let targetChannel = channel;
  const moved = targetChannelId !== undefined && targetChannelId !== channel.id;
  if (moved) {
    const target = await findChannelById(targetChannelId);
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Ziel-Kanal nicht gefunden.');
    if (target.userId !== channel.userId && user.role !== 'admin') {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Videos können nur zwischen Kanälen desselben Kontos verschoben werden.',
      );
    }
    // Der ActivityPub-Actor wechselt: beim alten Kanal remote löschen,
    // beim neuen wird unten neu angekündigt
    if (video.status === 'ready' && video.visibility === 'public') {
      const { federateVideoDelete } = await import('./federation.js');
      await federateVideoDelete(video.id, channel).catch(() => {});
    }
    await db.update(videos).set({ channelId: target.id }).where(eq(videos.id, video.id));
    targetChannel = target;
  }

  if (Object.keys(fields).length > 0) {
    await db.update(videos).set(fields).where(eq(videos.id, video.id));
  }
  if (newTags !== undefined) {
    await setVideoTags(video.id, newTags);
  }
  await reindexVideo(video.id);

  const updated = (await findVideoById(video.id))!;
  // Metadaten-/Sichtbarkeits-Änderungen an Follower föderieren
  if (updated.status === 'ready') {
    const { federateVideo, federateVideoDelete } = await import('./federation.js');
    if (updated.visibility === 'public') {
      await federateVideo(updated, targetChannel, moved ? 'Create' : 'Update').catch(() => {});
    } else if (video.visibility === 'public' && !moved) {
      // war öffentlich, ist es nicht mehr → remote löschen
      await federateVideoDelete(updated.id, targetChannel).catch(() => {});
    }
  }
  // Ready-Video wurde (jetzt) öffentlich → Abonnenten benachrichtigen
  // (idempotent über followersNotifiedAt, geplante Videos überspringt der Service)
  if (updated.status === 'ready' && updated.visibility === 'public') {
    const { notifyFollowersOfVideo } = await import('./notifications.js');
    await notifyFollowersOfVideo(updated.id).catch(() => {});
  }
  return toPublicVideo(updated, targetChannel);
}

export async function deleteVideo(user: DbUser, videoId: string): Promise<void> {
  const { video, channel } = await assertVideoOwner(videoId, user);
  if (video.visibility === 'public' && video.status === 'ready') {
    const { federateVideoDelete } = await import('./federation.js');
    await federateVideoDelete(video.id, channel).catch(() => {});
  }
  await deleteMediaDir(`videos/${video.id}`);
  await db.delete(videos).where(eq(videos.id, video.id));
  await removeFromIndex(video.id);
}

// Wird vom tus-Upload-Hook aufgerufen, sobald die Datei vollständig ist.
export async function markUploadComplete(videoId: string, originalPath: string): Promise<void> {
  await db.update(videos).set({ status: 'queued', originalPath }).where(eq(videos.id, videoId));
}

export async function setVideoThumbnail(
  user: DbUser,
  videoId: string,
  imageData: Buffer,
): Promise<string> {
  const { video } = await assertVideoOwner(videoId, user);
  const processed = await processImage(imageData, { width: 1280, height: 720 });
  const relPath = await saveMediaFile(
    `videos/${video.id}`,
    `thumb-custom-${Date.now()}.webp`,
    processed,
  );
  if (video.thumbnailPath?.includes('thumb-custom-')) {
    await deleteMediaFile(video.thumbnailPath);
  }
  await db.update(videos).set({ thumbnailPath: relPath }).where(eq(videos.id, video.id));
  return relPath;
}

export async function listChannelVideos(
  channel: DbChannel,
  viewer: DbUser | null,
  opts: {
    type?: 'video' | 'short';
    sort?: 'newest' | 'popular' | 'oldest';
    cursor?: number;
    limit?: number;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const sort = opts.sort ?? 'newest';
  const isOwner = viewer !== null && (channel.userId === viewer.id || viewer.role === 'admin');
  const limit = Math.min(opts.limit ?? 24, 50);

  // Gesperrter Kanal: für Fremde/Gäste keine Videos
  if (!isOwner && channel.bannedAt !== null) return { items: [], nextCursor: null };

  // Upload-Entwürfe ohne fertige Datei tauchen nirgends auf (Auto-Cleanup nach 24 h)
  const conditions = [eq(videos.channelId, channel.id), ne(videos.status, 'uploading')];
  if (!isOwner) {
    conditions.push(
      eq(videos.visibility, 'public'),
      eq(videos.status, 'ready'),
      // geplante Videos erst ab ihrem Veröffentlichungszeitpunkt
      or(isNull(videos.publishedAt), lte(videos.publishedAt, Date.now()))!,
    );
  }
  if (opts.type === 'short') conditions.push(eq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(eq(videos.isShort, false));
  // Cursor läuft über createdAt — bei „Beliebt" (views) gibt es keine stabile
  // Cursor-Grenze, dort wird ohne Pagination nur die erste Seite geliefert
  if (opts.cursor && sort !== 'popular') {
    conditions.push(
      sort === 'oldest' ? gt(videos.createdAt, opts.cursor) : lt(videos.createdAt, opts.cursor),
    );
  }

  const order =
    sort === 'popular'
      ? [desc(videos.views), desc(videos.createdAt)]
      : sort === 'oldest'
        ? [asc(videos.createdAt)]
        : [desc(videos.createdAt)];

  const rows = await db
    .select()
    .from(videos)
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((v) => toPublicVideo(v, channel)));
  return {
    items,
    nextCursor:
      rows.length > limit && sort !== 'popular' ? (page[page.length - 1]?.createdAt ?? null) : null,
  };
}

// Öffentlicher Feed (Startseite): public + ready + veröffentlicht, neueste zuerst.
export async function listPublicFeed(
  opts: { type?: 'video' | 'short'; cursor?: number; limit?: number; category?: string } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const conditions = [
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
  ];
  if (opts.type === 'short') conditions.push(eq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(eq(videos.isShort, false));
  if (opts.cursor) conditions.push(lt(videos.publishedAt, opts.cursor));
  // Kategorie-Filter (Slug → ID). Unbekannter Slug ⇒ leeres Ergebnis.
  if (opts.category) {
    const cat = await findCategoryBySlug(opts.category);
    if (!cat) return { items: [], nextCursor: null };
    conditions.push(eq(videos.categoryId, cat.id));
  }

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    .orderBy(desc(videos.publishedAt))
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  return {
    items,
    nextCursor: rows.length > limit ? (page[page.length - 1]?.video.publishedAt ?? null) : null,
  };
}

// „Weitere Videos" auf der Watch-Seite: erst gleicher Kanal, dann global auffüllen.
export async function listRelatedVideos(videoId: string, limit = 12): Promise<PublicVideo[]> {
  const video = await findVideoById(videoId);
  if (!video) return [];
  const channelFeed = await listPublicFeed({ limit: limit + 1 });
  const sameChannel = channelFeed.items.filter(
    (v) => v.channel.id === video.channelId && v.id !== videoId,
  );
  const others = channelFeed.items.filter(
    (v) => v.channel.id !== video.channelId && v.id !== videoId,
  );
  return [...sameChannel, ...others].slice(0, limit);
}

// Videos zu einem Tag (öffentlich)
export async function listVideosByTag(
  tagName: string,
  opts: { cursor?: number; limit?: number } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const conditions = [
    eq(tags.name, tagName.toLowerCase()),
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
  ];
  if (opts.cursor) conditions.push(lt(videos.publishedAt, opts.cursor));

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videoTags)
    .innerJoin(tags, eq(videoTags.tagId, tags.id))
    .innerJoin(videos, eq(videoTags.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    .orderBy(desc(videos.publishedAt))
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  return {
    items,
    nextCursor: rows.length > limit ? (page[page.length - 1]?.video.publishedAt ?? null) : null,
  };
}

// Studio-Ansicht: alle Videos des Nutzers über alle Kanäle, alle Status,
// inkl. Transcoding-Fortschritt laufender Jobs.
export async function listMyVideos(user: DbUser): Promise<PublicVideo[]> {
  const { progressByVideo } = await import('./transcodeJobs.js');
  const myChannels = await db.select().from(channels).where(eq(channels.userId, user.id)).all();
  if (myChannels.length === 0) return [];
  const channelMap = new Map(myChannels.map((c) => [c.id, c]));
  const rows = await db
    .select()
    .from(videos)
    .where(
      and(
        inArray(
          videos.channelId,
          myChannels.map((c) => c.id),
        ),
        // laufende/abgebrochene Uploads nicht im Studio anzeigen
        ne(videos.status, 'uploading'),
      ),
    )
    .orderBy(desc(videos.createdAt))
    .all();
  const progress = await progressByVideo(
    rows.filter((v) => v.status === 'processing').map((v) => v.id),
  );
  return Promise.all(
    rows.map(async (v) => {
      const pub = await toPublicVideo(v, channelMap.get(v.channelId));
      const p = progress.get(v.id);
      return p !== undefined ? { ...pub, processingProgress: p } : pub;
    }),
  );
}
