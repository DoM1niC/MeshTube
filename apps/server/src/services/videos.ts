import {
  notInArray,
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type {
  SensitiveType,
  CreateVideoRequest,
  PublicVideo,
  UpdateVideoRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channels,
  follows,
  playlistItems,
  videoCollaborators,
  videoReactions,
  videos,
  videoTags,
  tags,
  watchHistory,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { isChannelLive } from '../lib/liveState.js';
import { categoryExists, categoryRefFor, findCategoryBySlug } from './categories.js';
import { hiddenFeedFiltersByUserId, userHiddenExclusion } from './hiddenFeed.js';
import { blockedChannelExclusion, blockedChannelIds } from './blocks.js';
import { canViewChannel, channelViewableSql, type Viewer } from './channelAccess.js';
import { canViewVideoByAudience, videoAudienceListSql } from './videoAudience.js';
import { assertChannelEditor, findChannelById, type DbChannel } from './channels.js';
import { acceptedCollaborators, isVideoCollabEditor } from './collaborations.js';
import {
  deleteMediaDir,
  deleteMediaFile,
  mediaUrl,
  processImage,
  saveMediaFile,
  videoMediaUrl,
} from './media.js';
import { assertQuotaAllows } from './quota.js';
import { reindexVideo, removeFromIndex } from './search.js';
import { getSettings } from './settings.js';
import {
  discoveryHiddenTypes,
  hiddenSensitiveTypes,
  hiddenSensitiveTypesByUserId,
  mergeSensitiveTypes,
} from './sensitive.js';
import { addDailyWatchSeconds } from './statsDaily.js';
import { isInstanceModerator, type DbUser } from './users.js';

export type DbVideo = typeof videos.$inferSelect;

export function normalizeTag(raw: string): string | null {
  const tag = raw.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, ' ').trim();
  if (!tag || tag.length > 30) return null;
  return tag;
}

// Globale Tag-Vorschläge: bereits verwendete Tags, die den Suchbegriff enthalten
// (Substring, nicht nur Präfix). Präfix-Treffer zuerst, dann nach Nutzung.
export async function suggestTags(query: string): Promise<string[]> {
  const q = query.trim().toLowerCase().replace(/[%_]/g, '');
  if (!q) return [];
  const usage = sql<number>`count(${videoTags.videoId})`;
  const rows = await db
    .select({ name: tags.name })
    .from(tags)
    .leftJoin(videoTags, eq(videoTags.tagId, tags.id))
    .where(like(tags.name, `%${q}%`))
    .groupBy(tags.id)
    .orderBy(sql`case when ${tags.name} like ${q + '%'} then 0 else 1 end`, desc(usage))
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

// „Verstecken"-Richtlinie: sensible Videos dieser Kategorien aus Listen filtern
function sensitiveExclusion(hidden: SensitiveType[]) {
  return hidden.length > 0
    ? [or(isNull(videos.sensitiveType), notInArray(videos.sensitiveType, hidden))!]
    : [];
}

export async function toPublicVideo(video: DbVideo, channel?: DbChannel): Promise<PublicVideo> {
  const ch = channel ?? (await findChannelById(video.channelId))!;
  const settings = await getSettings();
  // videoMediaUrl() entscheidet pro Datei, ob sie öffentlich (cachebar, ohne
  // Token) oder geschützt (mit kurzlebigem Token) ausgeliefert wird — und fragt
  // dafür den Wächter selbst. Eine Heuristik hier wäre falsch: Kreis-Freigaben
  // in öffentlichen Kanälen fielen sonst durch.
  const [thumbnailUrl, previewUrl, hlsUrl] = await Promise.all([
    videoMediaUrl(video.thumbnailPath, video.id),
    video.status === 'ready'
      ? videoMediaUrl(`videos/${video.id}/thumbs/preview.webp`, video.id)
      : null,
    video.status === 'ready' ? videoMediaUrl(video.hlsPath, video.id) : null,
  ]);
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    visibility: video.visibility,
    status: video.status,
    isShort: video.isShort,
    shortPreference: video.shortPreference,
    sensitiveType: video.sensitiveType,
    durationSeconds: video.durationSeconds,
    thumbnailUrl,
    // animiertes Hover-Preview (vom Runner erzeugt)
    previewUrl,
    hlsUrl,
    views: video.views,
    likes: video.likesCount,
    dislikes: video.dislikesCount,
    commentsCount: video.commentsCount,
    createdAt: video.createdAt,
    publishedAt: video.publishedAt,
    tags: await getVideoTags(video.id),
    category: await categoryRefFor(video.categoryId),
    downloadEnabled: video.downloadEnabled,
    hasChatReplay: video.liveStreamId !== null && video.liveStartedAt !== null,
    // downloadbar nur wenn Instanz-Schalter + Uploader-Schalter an UND Original vorhanden
    downloadable: settings.downloadsEnabled && video.downloadEnabled && video.originalPath !== null,
    collaborators: await acceptedCollaborators(video.id),
    channel: {
      id: ch.id,
      handle: ch.handle,
      name: ch.name,
      avatarUrl: mediaUrl(ch.avatarPath),
      live: isChannelLive(ch.id),
      audience: ch.audience,
    },
  };
}

export async function findVideoById(id: string): Promise<DbVideo | undefined> {
  return db.select().from(videos).where(eq(videos.id, id)).get();
}

export async function assertVideoOwner(
  videoId: string,
  user: DbUser,
): Promise<{ video: DbVideo; channel: DbChannel }> {
  const video = await findVideoById(videoId);
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  const channel = await findChannelById(video.channelId);
  try {
    await assertChannelEditor(channel, user);
  } catch (err) {
    // Kein Bearbeiter des Video-Kanals → evtl. Bearbeiter eines angenommenen Collab-Kanals
    if (!(await isVideoCollabEditor(videoId, user))) throw err;
  }
  return { video, channel: channel! };
}

export async function createVideoDraft(user: DbUser, input: CreateVideoRequest): Promise<DbVideo> {
  const channel = await assertChannelEditor(await findChannelById(input.channelId), user);
  const title =
    input.title ?? (input.filename.replace(/\.[^.]+$/, '').slice(0, 120) || 'Neues Video');
  const video: typeof videos.$inferInsert = {
    id: uuidv7(),
    channelId: channel.id,
    title,
    status: 'uploading',
    // Entwurf bleibt PRIVAT, bis der Nutzer die Metadaten mindestens einmal
    // gespeichert hat — sonst ginge ein nie gespeicherter Upload nach dem
    // Transcoding ungewollt öffentlich (Formular-Default beim Speichern: public).
    visibility: 'private',
    // Upload-Wahl: feste Einstufung übersteht die Transcode-Heuristik
    shortPreference: input.shortPreference ?? 'auto',
    isShort: input.shortPreference === 'short',
    sensitiveType: input.sensitiveType ?? null,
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
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  // Größe ist vor dem Download unbekannt — mindestens „noch Platz" erzwingen
  await assertQuotaAllows(channel.userId, 0);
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
/**
 * Reine Sichtbarkeitsprüfung — OHNE DTO-Aufbau.
 *
 * Muss getrennt von getVideoForViewer bleiben: der /media-Wächter fragt hier an,
 * und toPublicVideo() baut seinerseits Medien-URLs über den Wächter. Würde die
 * Prüfung ein DTO erzeugen, entstünde eine Endlosrekursion.
 */
export async function canViewVideoRecord(
  video: DbVideo,
  channel: DbChannel,
  viewer: DbUser | null,
): Promise<boolean> {
  // Moderatoren sehen alles — sie müssen gemeldete private Videos prüfen können
  const isOwner = viewer !== null && (channel.userId === viewer.id || isInstanceModerator(viewer));
  if (isOwner) return true;
  const scheduled = video.publishedAt !== null && video.publishedAt > Date.now();
  if (video.status !== 'ready' || scheduled || channel.bannedAt !== null) return false;
  // deckt private (nur Inhaber) UND circle (freigegebene Nutzer) ab
  if (!(await canViewVideoByAudience(video, channel, viewer))) return false;
  // Kanal-Sichtbarkeit (private/registered/circle)
  return canViewChannel(channel, viewer);
}

export async function getVideoForViewer(id: string, viewer: DbUser | null): Promise<PublicVideo> {
  const video = await findVideoById(id);
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  const channel = (await findChannelById(video.channelId))!;
  if (!(await canViewVideoRecord(video, channel, viewer))) {
    throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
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

  // Einstufung Short/Video: Wahl sofort anwenden — 'auto' folgt der Dauer-Regel
  // (≤ shortMaxSeconds ⇒ Short), 'short'/'video' setzen fest.
  let derivedIsShort: boolean | undefined;
  if (fields.shortPreference !== undefined) {
    if (fields.shortPreference === 'auto') {
      const { shortMaxSeconds } = await getSettings();
      derivedIsShort = video.durationSeconds !== null && video.durationSeconds <= shortMaxSeconds;
    } else {
      derivedIsShort = fields.shortPreference === 'short';
    }
  }

  if (Object.keys(fields).length > 0 || derivedIsShort !== undefined) {
    await db
      .update(videos)
      .set({ ...fields, ...(derivedIsShort !== undefined ? { isShort: derivedIsShort } : {}) })
      .where(eq(videos.id, video.id));
  }
  if (newTags !== undefined) {
    await setVideoTags(video.id, newTags);
  }
  // Sichtbarkeit/Download können sich geändert haben → /media-Wächter-Cache verwerfen,
  // sonst bliebe eine gerade auf privat gestellte Datei bis zu 60 s abrufbar.
  const { invalidateMediaAccess } = await import('./mediaAccess.js');
  invalidateMediaAccess(video.id);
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

// Verarbeitungsstand fürs Studio (Polling): Status + Runner-Fortschritt.
export async function getOwnVideoProcessing(
  user: DbUser,
  videoId: string,
): Promise<{ status: DbVideo['status']; progress: number }> {
  const { video } = await assertVideoOwner(videoId, user);
  const { progressByVideo } = await import('./transcodeJobs.js');
  const progress = (await progressByVideo([video.id])).get(video.id) ?? 0;
  return { status: video.status, progress };
}

// ── Schnitt über den Runner (Trim / Short-Clip) ──────────────────────

function assertEditableRange(video: DbVideo, startSeconds: number, endSeconds: number): void {
  if (video.status !== 'ready' || !video.originalPath) {
    throw new ApiError(
      409,
      'NOT_EDITABLE',
      'Nur fertige Videos mit Originaldatei sind schneidbar.',
    );
  }
  const duration = video.durationSeconds ?? 0;
  if (endSeconds > duration + 1) {
    throw new ApiError(400, 'RANGE_INVALID', 'Der Bereich liegt außerhalb des Videos.');
  }
}

// Video selbst zuschneiden: Runner schneidet das Original und transkodiert neu.
export async function startTrim(
  user: DbUser,
  videoId: string,
  range: { startSeconds: number; endSeconds: number },
): Promise<void> {
  const { video } = await assertVideoOwner(videoId, user);
  assertEditableRange(video, range.startSeconds, range.endSeconds);
  const { createEditJob } = await import('./transcodeJobs.js');
  await createEditJob(videoId, {
    kind: 'trim',
    startSeconds: range.startSeconds,
    endSeconds: range.endSeconds,
  });
}

// Aus einem Bereich ein NEUES Short erzeugen (9:16-Ausschnitt, eigener Entwurf).
export async function createShortClip(
  user: DbUser,
  videoId: string,
  input: { startSeconds: number; endSeconds: number; cropX: number; title?: string },
): Promise<DbVideo> {
  const { video, channel } = await assertVideoOwner(videoId, user);
  assertEditableRange(video, input.startSeconds, input.endSeconds);
  const { shortMaxSeconds } = await getSettings();
  if (input.endSeconds - input.startSeconds > shortMaxSeconds) {
    throw new ApiError(
      400,
      'CLIP_TOO_LONG',
      `Ein Short darf höchstens ${shortMaxSeconds} Sekunden lang sein.`,
    );
  }

  const clip: typeof videos.$inferInsert = {
    id: uuidv7(),
    channelId: channel.id,
    title: (input.title ?? `${video.title} (Short)`).slice(0, 120),
    description: video.description,
    // Entwurf: bleibt privat, bis der Nutzer das fertige Short prüft/veröffentlicht
    visibility: 'private',
    status: 'queued',
    shortPreference: 'short',
    isShort: true,
    sensitiveType: video.sensitiveType,
    categoryId: video.categoryId,
    createdAt: Date.now(),
  };
  await db.insert(videos).values(clip);
  const { createEditJob } = await import('./transcodeJobs.js');
  await createEditJob(clip.id, {
    kind: 'clip',
    startSeconds: input.startSeconds,
    endSeconds: input.endSeconds,
    cropX: input.cropX,
    sourceVideoId: video.id,
  });
  await reindexVideo(clip.id);
  return (await findVideoById(clip.id))!;
}

export async function deleteVideo(user: DbUser, videoId: string): Promise<void> {
  // Instanz-Moderatoren dürfen fremde Videos LÖSCHEN (Moderation), aber nicht
  // bearbeiten — deshalb hier ein eigener Durchgriff statt assertVideoOwner.
  let video: DbVideo;
  let channel: DbChannel;
  if (isInstanceModerator(user)) {
    const found = await findVideoById(videoId);
    if (!found) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
    video = found;
    channel = (await findChannelById(found.channelId))!;
  } else {
    ({ video, channel } = await assertVideoOwner(videoId, user));
  }
  if (video.visibility === 'public' && video.status === 'ready') {
    const { federateVideoDelete } = await import('./federation.js');
    await federateVideoDelete(video.id, channel).catch(() => {});
  }
  await deleteMediaDir(`videos/${video.id}`);
  await db.delete(videos).where(eq(videos.id, video.id));
  // playlist_items.videoId hat keinen FK-Cascade mehr (polymorph lokal/remote) →
  // Einträge dieses Videos manuell entfernen.
  await db.delete(playlistItems).where(eq(playlistItems.videoId, video.id));
  await removeFromIndex(video.id);
}

// Wird vom tus-Upload-Hook aufgerufen, sobald die Datei vollständig ist.
// sizeBytes belastet sofort Kontingent + Tageslimit (storage_bytes wird nach
// dem Transcoding durch den echten Plattenverbrauch ersetzt).
export async function markUploadComplete(
  videoId: string,
  originalPath: string,
  sizeBytes: number | null = null,
): Promise<void> {
  await db
    .update(videos)
    .set({
      status: 'queued',
      originalPath,
      ...(sizeBytes !== null ? { originalSizeBytes: sizeBytes, storageBytes: sizeBytes } : {}),
    })
    .where(eq(videos.id, videoId));
}

export async function setVideoThumbnail(
  user: DbUser,
  videoId: string,
  imageData: Buffer,
): Promise<string> {
  const { video } = await assertVideoOwner(videoId, user);
  // Stories sind 9:16 — das Thumbnail folgt dem Kartenformat
  const processed = await processImage(
    imageData,
    video.isShort ? { width: 720, height: 1280 } : { width: 1280, height: 720 },
  );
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

// Sichtbarkeits-Bedingungen für die Videos EINES Kanals. Liste und Zähler teilen
// sie sich, damit im Kanal-Kopf nie mehr steht, als die Liste zeigt (ein frisch
// importierter Kanal hat z. B. hunderte Zeilen, aber bis der Runner durch ist
// keine einzige mit status='ready'). null = Zuschauer darf den Kanal nicht sehen.
async function channelVideoConditions(channel: DbChannel, viewer: DbUser | null) {
  const isOwner = viewer !== null && (channel.userId === viewer.id || isInstanceModerator(viewer));
  // Gesperrter Kanal: für Fremde/Gäste keine Videos
  if (!isOwner && channel.bannedAt !== null) return null;
  // Kanal-Sichtbarkeit (private/registered/circle): Unbefugte sehen keine Videos
  if (!isOwner && !(await canViewChannel(channel, viewer))) return null;

  // Videos, bei denen dieser Kanal angenommener Mit-Produzent ist → erscheinen ebenfalls
  const collabRows = await db
    .select({ videoId: videoCollaborators.videoId })
    .from(videoCollaborators)
    .where(
      and(eq(videoCollaborators.channelId, channel.id), eq(videoCollaborators.status, 'accepted')),
    )
    .all();
  const collabVideoIds = collabRows.map((r) => r.videoId);
  const channelMatch =
    collabVideoIds.length > 0
      ? or(eq(videos.channelId, channel.id), inArray(videos.id, collabVideoIds))!
      : eq(videos.channelId, channel.id);

  // Upload-Entwürfe ohne fertige Datei tauchen nirgends auf (Auto-Cleanup nach 24 h)
  const conditions = [channelMatch, ne(videos.status, 'uploading')];
  if (!isOwner) {
    conditions.push(
      // öffentlich — plus Kreis-Videos, für die dieser Zuschauer freigegeben ist
      videoAudienceListSql(viewer),
      eq(videos.status, 'ready'),
      // geplante Videos erst ab ihrem Veröffentlichungszeitpunkt
      or(isNull(videos.publishedAt), lte(videos.publishedAt, Date.now()))!,
      // „Verstecken"-Richtlinie des Zuschauers (Inhaber sieht alles)
      ...sensitiveExclusion(await hiddenSensitiveTypes(viewer)),
    );
  }
  return conditions;
}

// Zählt genau das, was dieser Zuschauer auf der Kanalseite auch wirklich sieht.
export async function countChannelVideos(
  channel: DbChannel,
  viewer: DbUser | null,
): Promise<number> {
  const conditions = await channelVideoConditions(channel, viewer);
  if (!conditions) return 0;
  const row = await db
    .select({ count: sql<number>`count(*)` })
    .from(videos)
    .where(and(...conditions))
    .get();
  return row?.count ?? 0;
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
  const limit = Math.min(opts.limit ?? 24, 50);

  const conditions = await channelVideoConditions(channel, viewer);
  if (!conditions) return { items: [], nextCursor: null };
  if (opts.type === 'short') conditions.push(eq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(eq(videos.isShort, false));
  // Cursor läuft bei Neueste/Älteste über createdAt. Bei „Beliebt" (views) gibt
  // es keine stabile Cursor-Grenze — dort paginieren wir über einen Offset
  // (id als Tiebreaker hält die Reihenfolge bei gleichen views deterministisch).
  if (opts.cursor && sort !== 'popular') {
    conditions.push(
      sort === 'oldest' ? gt(videos.createdAt, opts.cursor) : lt(videos.createdAt, opts.cursor),
    );
  }
  const offset = sort === 'popular' ? (opts.cursor ?? 0) : 0;

  const order =
    sort === 'popular'
      ? [desc(videos.views), desc(videos.createdAt), desc(videos.id)]
      : sort === 'oldest'
        ? [asc(videos.createdAt)]
        : [desc(videos.createdAt)];

  const rows = await db
    .select()
    .from(videos)
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  // Collab-Videos behalten ihren echten Haupt-Kanal (nicht diesen Mit-Kanal)
  const items = await Promise.all(
    page.map((v) => toPublicVideo(v, v.channelId === channel.id ? channel : undefined)),
  );
  return {
    items,
    nextCursor:
      rows.length > limit
        ? sort === 'popular'
          ? offset + limit
          : (page[page.length - 1]?.createdAt ?? null)
        : null,
  };
}

// Öffentlicher Feed (Startseite): public + ready + veröffentlicht, neueste zuerst.
export async function listPublicFeed(
  opts: {
    type?: 'video' | 'short';
    cursor?: number;
    limit?: number;
    category?: string;
    /** sensible Kategorien, die dieser Zuschauer versteckt (Richtlinie „hide") */
    hidden?: SensitiveType[];
    /** vom Nutzer ausgeblendete Kategorie-IDs / Tag-Namen (personalisierte Feeds) */
    hiddenCategoryIds?: string[];
    hiddenTagNames?: string[];
    /** vom Nutzer blockierte Kanal-IDs */
    blockedIds?: string[];
    /** Zuschauer für die Kanal-Sichtbarkeit (audience) */
    viewer?: Viewer;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  // Sortier-/Cursor-Schlüssel: veröffentlichtes Datum, ersatzweise Erstellzeit.
  // Sonst landen Videos ohne publishedAt (SQLite: NULL zuletzt bei DESC) am Ende
  // und fallen aus der ersten Seite — obwohl sie frisch sind.
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  const conditions = [
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts.viewer ?? null),
    ...sensitiveExclusion(opts.hidden ?? []),
    ...userHiddenExclusion(opts.hiddenCategoryIds ?? [], opts.hiddenTagNames ?? []),
    ...blockedChannelExclusion(opts.blockedIds ?? []),
  ];
  if (opts.type === 'short') conditions.push(eq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(eq(videos.isShort, false));
  if (opts.cursor) conditions.push(lt(sortKey, opts.cursor));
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
    .orderBy(desc(sortKey))
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  const last = page[page.length - 1]?.video;
  return {
    items,
    nextCursor: rows.length > limit && last ? (last.publishedAt ?? last.createdAt) : null,
  };
}

// ── Personalisierte / gefilterte Feeds (nur eingeloggte Nutzer) ──────────

// Gemeinsame Grundbedingungen: öffentlich, fertig, veröffentlicht, Kanal nicht
// gesperrt. type steuert Video vs. Short (Default: Videos, keine Shorts).
function baseFeedConditions(
  now: number,
  opts?: {
    type?: 'video' | 'short';
    hidden?: SensitiveType[];
    blockedIds?: string[];
    viewer?: Viewer;
  },
) {
  return [
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    eq(videos.isShort, opts?.type === 'short'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts?.viewer ?? null),
    ...sensitiveExclusion(opts?.hidden ?? []),
    ...blockedChannelExclusion(opts?.blockedIds ?? []),
  ];
}

// Höchstzahl Kanäle in einer IN-Liste (SQLite-Parameterlimit sicher unterschreiten)
const MAX_FEED_CHANNELS = 1000;

// IDs der abonnierten lokalen Kanäle (begrenzt)
async function subscribedChannelIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: follows.channelId })
    .from(follows)
    .where(and(eq(follows.userId, userId), isNotNull(follows.channelId)))
    .all();
  return rows
    .map((r) => r.id)
    .filter((id): id is string => id !== null)
    .slice(0, MAX_FEED_CHANNELS);
}

// Signal-Kanäle für „Für dich": abonniert ∪ Kanäle selbst gelikter Videos
async function personalizedChannelIds(userId: string): Promise<string[]> {
  const subs = await subscribedChannelIds(userId);
  const liked = await db
    .select({ id: videos.channelId })
    .from(videoReactions)
    .innerJoin(videos, eq(videoReactions.videoId, videos.id))
    .where(and(eq(videoReactions.userId, userId), eq(videoReactions.type, 'like')))
    .all();
  const set = new Set<string>(subs);
  for (const r of liked) if (r.id) set.add(r.id);
  return [...set].slice(0, MAX_FEED_CHANNELS);
}

// gemeinsamer Kern für Abo-/Für-dich-Feed (Kanal-gefiltert, nach publishedAt).
// „fertig geschaut" wird per NOT EXISTS ausgeblendet (keine riesige IN-Liste).
async function feedByChannels(
  channelIds: string[],
  opts: {
    cursor?: number;
    limit?: number;
    excludeCompletedFor?: string;
    type?: 'video' | 'short';
    hidden?: SensitiveType[];
    blockedIds?: string[];
    viewer?: Viewer;
  },
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  const conditions = [
    ...baseFeedConditions(now, {
      type: opts.type,
      hidden: opts.hidden,
      blockedIds: opts.blockedIds,
      viewer: opts.viewer,
    }),
    inArray(videos.channelId, channelIds),
  ];
  if (opts.excludeCompletedFor) {
    conditions.push(
      sql`not exists (select 1 from watch_history wh where wh.video_id = ${videos.id} and wh.user_id = ${opts.excludeCompletedFor} and wh.completed = 1)`,
    );
  }
  if (opts.cursor) conditions.push(lt(sortKey, opts.cursor));
  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    .orderBy(desc(sortKey))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  const last = page[page.length - 1]?.video;
  return {
    items,
    nextCursor: rows.length > limit && last ? (last.publishedAt ?? last.createdAt) : null,
  };
}

// „Abonnements": nur Videos abonnierter lokaler Kanäle
export async function listSubscribedFeed(
  userId: string,
  opts: { cursor?: number; limit?: number; type?: 'video' | 'short' } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const channelIds = await subscribedChannelIds(userId);
  if (channelIds.length === 0) return { items: [], nextCursor: null };
  // type steuert Video- vs. Short-Feed: Abo-Videos (Default) getrennt von
  // Abo-Shorts (type=short) — wie die Video/Shorts-Trennung auf der Startseite.
  // Abo-Listen sind Start-Flächen → Discovery-Regel der Instanz greift zusätzlich.
  return feedByChannels(channelIds, {
    ...opts,
    hidden: mergeSensitiveTypes(
      await hiddenSensitiveTypesByUserId(userId),
      await discoveryHiddenTypes(),
    ),
    blockedIds: await blockedChannelIds(userId),
    // Personalisierter Feed → als der Nutzer selbst filtern (nicht als Admin)
    viewer: { id: userId, role: 'user' },
  });
}

// „Für dich": Videos aus abonnierten + gelikten Kanälen. Ranking wie beim
// Shorts-Feed, damit auf der Startseite nicht immer dieselben Videos kommen:
// frische (ungesehen & ungelikten) zuerst nach Datum, danach bereits
// Gesehene/Gelikten — und zwar am längsten NICHT angefasste zuerst (Rotation),
// weil jeder View/Like den Zeitstempel aktualisiert und das Video ans Ende
// schiebt. Fertig Geschautes bleibt ganz draußen. Ohne Signale → öffentlicher
// Feed. Offset-Pagination (Ranking ist keine reine Zeitachse); der Client
// dedupliziert per ID, desc(videos.id) hält Gleichstände deterministisch.
export async function listPersonalizedFeed(
  userId: string,
  opts: { cursor?: number; limit?: number } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  // „Für dich" ist eine Start-/Empfehlungs-Fläche → Discovery-Regel greift zusätzlich.
  const hidden = mergeSensitiveTypes(
    await hiddenSensitiveTypesByUserId(userId),
    await discoveryHiddenTypes(),
  );
  const userHidden = await hiddenFeedFiltersByUserId(userId);
  const blocked = await blockedChannelIds(userId);
  const viewer: Viewer = { id: userId, role: 'user' };
  const publicFallback = {
    hidden,
    hiddenCategoryIds: userHidden.categoryIds,
    hiddenTagNames: userHidden.tagNames,
    blockedIds: blocked,
    viewer,
  };
  const channelIds = await personalizedChannelIds(userId);
  if (channelIds.length === 0) {
    return listPublicFeed({
      type: 'video',
      cursor: opts.cursor,
      limit: opts.limit,
      ...publicFallback,
    });
  }
  const limit = Math.min(opts.limit ?? 24, 50);
  const offset = Math.max(0, opts.cursor ?? 0);
  const now = Date.now();

  // Wann zuletzt gesehen bzw. geliked? (NULL = nie). Steuert Tier + Rotation.
  const seenAt = sql`(select wh.watched_at from watch_history wh where wh.video_id = ${videos.id} and wh.user_id = ${userId})`;
  const likedAt = sql`(select vr.created_at from video_reactions vr where vr.video_id = ${videos.id} and vr.user_id = ${userId} and vr.type = 'like')`;
  // Engagement: bereits angeschaut (+1) und/oder geliked (+1). 0 = frisch → oben.
  const engaged = sql<number>`((case when ${seenAt} is null then 0 else 1 end) + (case when ${likedAt} is null then 0 else 1 end))`;
  // Zuletzt „angefasst" (spätester View/Like) — für die Rotation der Gesehenen.
  const lastTouched = sql`(max(coalesce(${seenAt}, 0), coalesce(${likedAt}, 0)))`;

  const conditions = [
    ...baseFeedConditions(now, { type: 'video', hidden, blockedIds: blocked, viewer }),
    inArray(videos.channelId, channelIds),
    ...userHiddenExclusion(userHidden.categoryIds, userHidden.tagNames),
    // fertig Geschautes bleibt draußen (wie „Weiterschauen")
    sql`not exists (select 1 from watch_history whc where whc.video_id = ${videos.id} and whc.user_id = ${userId} and whc.completed = 1)`,
  ];

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    .orderBy(
      // 1) frische (ungesehen & ungelikten) zuerst
      asc(engaged),
      // 2) frische: neueste zuerst (für engagte neutral = 0)
      desc(sql`(case when ${engaged} = 0 then ${videos.publishedAt} else 0 end)`),
      // 3) engagte: am längsten nicht angefasst zuerst → Rotation (für frische neutral)
      asc(sql`(case when ${engaged} > 0 then ${lastTouched} else 0 end)`),
      // 4) stabile Tiebreaker
      desc(videos.publishedAt),
      desc(videos.id),
    )
    .limit(limit + 1)
    .offset(offset)
    .all();

  // Nichts übrig (kleine Instanz / alles fertig geschaut)? Öffentlichen Feed
  // zeigen, damit „Für dich" nie fälschlich leer wirkt — mit denselben Filtern.
  if (rows.length === 0 && offset === 0) {
    return listPublicFeed({ type: 'video', limit: opts.limit, ...publicFallback });
  }
  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  return { items, nextCursor: rows.length > limit ? offset + limit : null };
}

// „Weiterschauen": angefangene, nicht fertig geschaute Videos (nach watchedAt).
// Eine begrenzte Seite ohne Cursor — watchedAt wird bei jedem Ping neu geschrieben,
// wäre also kein stabiler Paginierungsschlüssel; die Liste ist ohnehin klein.
export async function listContinueWatching(
  userId: string,
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const now = Date.now();
  const rows = await db
    .select({ video: videos, channel: channels, watched: watchHistory.positionSeconds })
    .from(watchHistory)
    .innerJoin(videos, eq(watchHistory.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(
      and(
        eq(watchHistory.userId, userId),
        eq(watchHistory.completed, false),
        gt(watchHistory.positionSeconds, 15),
        ...baseFeedConditions(now, {
          hidden: await hiddenSensitiveTypesByUserId(userId),
          blockedIds: await blockedChannelIds(userId),
          viewer: { id: userId, role: 'user' },
        }),
      ),
    )
    .orderBy(desc(watchHistory.watchedAt))
    .limit(60)
    .all();
  const items = await Promise.all(
    rows.map(async (r) => ({
      ...(await toPublicVideo(r.video, r.channel)),
      watchedSeconds: r.watched,
    })),
  );
  return { items, nextCursor: null };
}

// ── Wiedergabe-Fortschritt (sitzungsübergreifend) ────────────────────────

export async function saveWatchProgress(
  userId: string,
  videoId: string,
  positionSeconds: number,
  durationSeconds: number | null,
): Promise<void> {
  const pos = Math.max(0, Math.floor(positionSeconds));
  const dur = durationSeconds && durationSeconds > 0 ? Math.floor(durationSeconds) : null;
  const reachedEnd = dur !== null && pos >= Math.max(dur * 0.9, dur - 20);
  // completed „latchen": ein einmal fertig geschautes Video bleibt fertig — erneutes
  // Öffnen (startet bei 0) setzt es nicht zurück, damit es nicht wieder in „Für dich"/
  // „Weiterschauen" auftaucht.
  const existing = await db
    .select({ completed: watchHistory.completed, positionSeconds: watchHistory.positionSeconds })
    .from(watchHistory)
    .where(and(eq(watchHistory.userId, userId), eq(watchHistory.videoId, videoId)))
    .get();
  const completed = existing?.completed === true || reachedEnd;
  // Vorwärts-Delta = tatsächlich neu geschaute Sekunden → präzise Tages-
  // Wiedergabezeit. Rückwärts/Neustart (negativ) wird ignoriert, Sprünge gedeckelt.
  // Hinweis: read-then-write ist nicht atomar — zwei gleichzeitige Pings derselben
  // Position (z. B. Pause + visibilitychange-Beacon) können das Delta doppelt
  // gutschreiben. Bewusst akzeptiert: rein statistisch, pro Race auf MAX_WATCH_DELTA
  // (60 s) gedeckelt — keine Transaktion im heißen Progress-Pfad.
  const watchDelta = pos - (existing?.positionSeconds ?? 0);
  if (watchDelta > 0) await addDailyWatchSeconds(videoId, watchDelta);
  const now = Date.now();
  await db
    .insert(watchHistory)
    .values({
      userId,
      videoId,
      watchedAt: now,
      positionSeconds: pos,
      durationSeconds: dur,
      completed,
    })
    .onConflictDoUpdate({
      target: [watchHistory.userId, watchHistory.videoId],
      set: { watchedAt: now, positionSeconds: pos, durationSeconds: dur, completed },
    });

  // „Später ansehen": gerade zu Ende geschaute Videos automatisch aus der Liste
  // nehmen (YouTube-Stil) — nur beim Übergang auf completed, nicht bei jedem Ping.
  if (reachedEnd && existing?.completed !== true) {
    const { removeFromWatchLaterIfPresent } = await import('./playlists.js');
    await removeFromWatchLaterIfPresent(userId, videoId).catch(() => {});
  }
}

export async function getWatchProgress(
  userId: string,
  videoId: string,
): Promise<{ position: number; duration: number | null; completed: boolean } | null> {
  const row = await db
    .select()
    .from(watchHistory)
    .where(and(eq(watchHistory.userId, userId), eq(watchHistory.videoId, videoId)))
    .get();
  if (!row) return null;
  return { position: row.positionSeconds, duration: row.durationSeconds, completed: row.completed };
}

// ── Personalisierter Shorts-Feed („Für dich" für Stories) ────────────────

// Signal-Tags, -Kanäle + -Kategorien aus gelikten UND geschauten Shorts.
async function shortsSignals(
  userId: string,
): Promise<{ tagIds: string[]; channelIds: string[]; categoryIds: string[] }> {
  const liked = await db
    .select({ videoId: videos.id, channelId: videos.channelId, categoryId: videos.categoryId })
    .from(videoReactions)
    .innerJoin(videos, eq(videoReactions.videoId, videos.id))
    .where(
      and(
        eq(videoReactions.userId, userId),
        eq(videoReactions.type, 'like'),
        eq(videos.isShort, true),
      ),
    )
    .all();
  const watched = await db
    .select({ videoId: videos.id, channelId: videos.channelId, categoryId: videos.categoryId })
    .from(watchHistory)
    .innerJoin(videos, eq(watchHistory.videoId, videos.id))
    .where(and(eq(watchHistory.userId, userId), eq(videos.isShort, true)))
    .orderBy(desc(watchHistory.watchedAt))
    .limit(200)
    .all();
  const signal = [...liked, ...watched];
  const signalVideoIds = [...new Set(signal.map((r) => r.videoId))].slice(0, 200);
  // Abonnierte Kanäle als Signal einbeziehen: neue Shorts abonnierter Kanäle sollen
  // in „Für dich" auftauchen, auch wenn man von dort noch nichts geschaut/geliked hat.
  const subs = await subscribedChannelIds(userId);
  const channelIds = [...new Set([...signal.map((r) => r.channelId), ...subs])].slice(0, 60);
  const categoryIds = [
    ...new Set(signal.map((r) => r.categoryId).filter((c): c is string => c !== null)),
  ].slice(0, 20);
  let tagIds: string[] = [];
  if (signalVideoIds.length > 0) {
    const tagRows = await db
      .select({ tagId: videoTags.tagId })
      .from(videoTags)
      .where(inArray(videoTags.videoId, signalVideoIds))
      .all();
    tagIds = [...new Set(tagRows.map((r) => r.tagId))].slice(0, 40);
  }
  return { tagIds, channelIds, categoryIds };
}

// Personalisierter Shorts-Feed („Story"). Ziel: beim Durchwischen NICHT immer
// dieselben Shorts. Sortier-Tiers:
//  1. ungesehene Shorts zuerst — nach Passung (Kanal/Kategorie/Tags), damit
//     Neues zu den Interessen oben steht;
//  2. danach bereits gesehene, aber:
//     a) noch nicht gelikte vor gelikten (Gelikten hat man „abgehakt");
//     b) am längsten NICHT mehr gesehene zuerst.
// Weil jeder View watch_history.watchedAt aktualisiert, sinkt ein frisch
// gewischter Short ans Ende des Gesehen-Tiers und taucht erst später wieder auf
// (Rotation statt Wiederholung). Offset-Cursor; der Client dedupliziert per ID.
export async function listPersonalizedShortsFeed(
  userId: string,
  opts: {
    cursor?: number;
    limit?: number;
    /** true = Discovery-Fläche (z. B. Shorts-Reihe der Startseite) → Instanz-
     *  Regel „sexuell/gewalttätig ausblenden" greift zusätzlich. Der immersive
     *  Swipe-Feed ruft mit false — dort zeigt der Warnschirm die Inhalte normal. */
    discovery?: boolean;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const offset = Math.max(0, opts.cursor ?? 0);
  const now = Date.now();
  const { tagIds, channelIds, categoryIds } = await shortsSignals(userId);
  const userHidden = await hiddenFeedFiltersByUserId(userId);
  const blocked = await blockedChannelIds(userId);

  // Score: passender Kanal (stark) + passende Kategorie + Anzahl passender Tags.
  // Shorts, die zu Tags ODER Kategorie des Nutzers passen, werden bevorzugt.
  const channelScore =
    channelIds.length > 0
      ? sql`(case when ${videos.channelId} in (${sql.join(
          channelIds.map((c) => sql`${c}`),
          sql`, `,
        )}) then 3 else 0 end)`
      : sql`0`;
  const categoryScore =
    categoryIds.length > 0
      ? sql`(case when ${videos.categoryId} in (${sql.join(
          categoryIds.map((c) => sql`${c}`),
          sql`, `,
        )}) then 2 else 0 end)`
      : sql`0`;
  const tagScore =
    tagIds.length > 0
      ? sql`(select count(*) from ${videoTags} where ${videoTags.videoId} = ${videos.id} and ${videoTags.tagId} in (${sql.join(
          tagIds.map((t) => sql`${t}`),
          sql`, `,
        )}))`
      : sql`0`;
  const score = sql<number>`(${channelScore} + ${categoryScore} + ${tagScore})`;

  // Wann zuletzt gesehen? NULL = noch nie. Steuert Gesehen-Tier + Rotation.
  const seenAt = sql`(select wh.watched_at from watch_history wh where wh.video_id = ${videos.id} and wh.user_id = ${userId})`;
  const isSeen = sql`(case when ${seenAt} is null then 0 else 1 end)`;

  const conditions = [
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    eq(videos.isShort, true),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql({ id: userId, role: 'user' }),
    ...sensitiveExclusion(
      mergeSensitiveTypes(
        await hiddenSensitiveTypesByUserId(userId),
        opts.discovery ? await discoveryHiddenTypes() : [],
      ),
    ),
    ...userHiddenExclusion(userHidden.categoryIds, userHidden.tagNames),
    ...blockedChannelExclusion(blocked),
  ];

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    .orderBy(
      // 1) ungesehene zuerst — Geschautes wird nicht sofort erneut gezeigt
      asc(isSeen),
      // 2) ungesehene: Relevanz (Kanal/Kategorie/Tags) BEVORZUGT, aber zufalls-
      //    durchmischt (score*2 dominiert, random 0–3) → „Zusammenhänge empfehlen".
      desc(sql`(case when ${isSeen} = 0 then ${score} * 2 + (abs(random()) % 4) else 0 end)`),
      // 3) unter den Gesehenen: das GERADE eben Gewischte (letzte 2 Min) ganz ans
      //    Ende — sonst käme es sofort wieder; alles andere ist gleichwertig.
      asc(sql`(case when ${isSeen} = 1 and ${seenAt} > ${now - 120_000} then 1 else 0 end)`),
      // 4) Rest bewusst ZUFÄLLIG — auch wenn ALLES gesehen ist, bleibt der Feed random.
      sql`random()`,
    )
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((r) => toPublicVideo(r.video, r.channel)));
  return { items, nextCursor: rows.length > limit ? offset + limit : null };
}

// „Weitere Videos" auf der Watch-Seite: erst gleicher Kanal, dann global auffüllen.
export type RelatedFilter =
  'alle' | 'kanal' | 'aehnlich' | 'empfehlungen' | 'neu' | 'angesehen' | 'tag';

// Verwandte Videos für die Watch-Seite — mit YouTube-artigen Filtern.
export async function listRelatedVideos(
  videoId: string,
  opts: { filter?: RelatedFilter; limit?: number; userId?: string; tag?: string } = {},
): Promise<PublicVideo[]> {
  const limit = opts.limit ?? 12;
  const filter = opts.filter ?? 'alle';
  const video = await findVideoById(videoId);
  if (!video) return [];
  const now = Date.now();
  // „Weitere Videos" ist eine Empfehlungs-Fläche → Discovery-Regel greift zusätzlich.
  const hidden = mergeSensitiveTypes(
    await hiddenSensitiveTypesByUserId(opts.userId ?? null),
    await discoveryHiddenTypes(),
  );
  // Empfehlungen respektieren auch die vom Nutzer ausgeblendeten Kategorien/Tags.
  const userHidden = opts.userId
    ? await hiddenFeedFiltersByUserId(opts.userId)
    : { categoryIds: [], tagNames: [] };
  const blocked = opts.userId ? await blockedChannelIds(opts.userId) : [];
  const viewer: Viewer = opts.userId ? { id: opts.userId, role: 'user' } : null;

  const base = () => [
    ...sensitiveExclusion(hidden),
    ...userHiddenExclusion(userHidden.categoryIds, userHidden.tagNames),
    ...blockedChannelExclusion(blocked),
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(viewer),
    ne(videos.id, videoId),
  ];
  const toPublic = (rows: Array<{ video: DbVideo; channel: DbChannel }>) =>
    Promise.all(rows.map((r) => toPublicVideo(r.video, r.channel)));

  // „Von diesem Kanal": nur Videos desselben Kanals
  if (filter === 'kanal') {
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base(), eq(videos.channelId, video.channelId)))
        .orderBy(desc(videos.publishedAt))
        .limit(limit)
        .all(),
    );
  }

  // „Kürzlich hochgeladen": neueste zuerst
  if (filter === 'neu') {
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base()))
        .orderBy(desc(videos.publishedAt))
        .limit(limit)
        .all(),
    );
  }

  // „Empfehlungen": personalisiert (eingeloggt) bzw. beliebteste (Gäste)
  if (filter === 'empfehlungen') {
    if (opts.userId) {
      const feed = await listPersonalizedFeed(opts.userId, { limit: limit + 1 });
      return feed.items.filter((v) => v.id !== videoId).slice(0, limit);
    }
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base()))
        .orderBy(desc(videos.views))
        .limit(limit)
        .all(),
    );
  }

  // „Angesehen": zuletzt geschaute Videos des Nutzers (Watch-History)
  if (filter === 'angesehen') {
    if (!opts.userId) return [];
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(watchHistory)
        .innerJoin(videos, eq(watchHistory.videoId, videos.id))
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base(), eq(watchHistory.userId, opts.userId)))
        .orderBy(desc(watchHistory.watchedAt))
        .limit(limit)
        .all(),
    );
  }

  // Themen-Chip: Videos mit genau diesem Tag (die Tags des aktuellen Videos
  // werden im Frontend als eigene Chips angeboten, wie bei YouTube)
  if (filter === 'tag' && opts.tag) {
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(videoTags, eq(videoTags.videoId, videos.id))
        .innerJoin(tags, eq(videoTags.tagId, tags.id))
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base(), eq(tags.name, opts.tag)))
        .orderBy(desc(videos.views), desc(videos.publishedAt))
        .limit(limit)
        .all(),
    );
  }

  // „Ähnlich": größte Tag-Überschneidung mit diesem Video
  if (filter === 'aehnlich') {
    const tagIds = (
      await db
        .select({ tagId: videoTags.tagId })
        .from(videoTags)
        .where(eq(videoTags.videoId, videoId))
        .all()
    ).map((r) => r.tagId);
    if (tagIds.length > 0) {
      const overlap = sql<number>`count(distinct ${videoTags.tagId})`;
      const rows = await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(videoTags, eq(videoTags.videoId, videos.id))
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base(), inArray(videoTags.tagId, tagIds)))
        .groupBy(videos.id)
        .orderBy(desc(overlap), desc(videos.publishedAt))
        .limit(limit)
        .all();
      if (rows.length > 0) return toPublic(rows);
    }
    // keine Tags / keine Treffer → Fallback auf „Alle"
  }

  // „Alle" (Default): gleicher Kanal zuerst, dann Rest — mit denselben Filtern
  const channelFeed = await listPublicFeed({
    limit: limit + 1,
    hidden,
    hiddenCategoryIds: userHidden.categoryIds,
    hiddenTagNames: userHidden.tagNames,
    viewer,
  });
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
  opts: {
    cursor?: number;
    limit?: number;
    hidden?: SensitiveType[];
    blockedIds?: string[];
    viewer?: Viewer;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  const conditions = [
    eq(tags.name, tagName.toLowerCase()),
    eq(videos.visibility, 'public'),
    eq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts.viewer ?? null),
    ...sensitiveExclusion(opts.hidden ?? []),
    ...blockedChannelExclusion(opts.blockedIds ?? []),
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
function myVideoSortColumn(sort?: string) {
  switch (sort) {
    case 'title':
      return videos.title;
    case 'status':
      return videos.status;
    case 'visibility':
      return videos.visibility;
    default:
      return videos.createdAt;
  }
}

export async function listMyVideos(
  user: DbUser,
  opts: {
    sort?: string;
    dir?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
    /** Titel-Suche (LIKE, ohne Wildcards des Nutzers) */
    q?: string;
    /** nur Videos dieses (eigenen) Kanals; unbekannt/fremd ⇒ leere Liste */
    channelId?: string;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const { progressByVideo } = await import('./transcodeJobs.js');
  const limit = Math.min(opts.limit ?? 30, 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const order = opts.dir === 'asc' ? asc : desc;
  const myChannels = await db.select().from(channels).where(eq(channels.userId, user.id)).all();
  if (myChannels.length === 0) return { items: [], nextCursor: null };
  const channelMap = new Map(myChannels.map((c) => [c.id, c]));

  // Kanal-Filter: auf einen eigenen Kanal einschränken; unbekannt/fremd ⇒ leer.
  const allChannelIds = myChannels.map((c) => c.id);
  const channelIds = opts.channelId
    ? allChannelIds.includes(opts.channelId)
      ? [opts.channelId]
      : []
    : allChannelIds;
  if (channelIds.length === 0) return { items: [], nextCursor: null };

  const rows = await db
    .select()
    .from(videos)
    .where(
      and(
        inArray(videos.channelId, channelIds),
        // laufende/abgebrochene Uploads nicht im Studio anzeigen
        ne(videos.status, 'uploading'),
        ...(opts.q ? [like(videos.title, `%${opts.q.replace(/[%_]/g, '')}%`)] : []),
      ),
    )
    // id (UUIDv7) als stabiler Tie-Breaker bei gleichen Sortierwerten
    .orderBy(order(myVideoSortColumn(opts.sort)), desc(videos.id))
    .limit(limit + 1)
    .offset(offset)
    .all();

  const page = rows.slice(0, limit);
  const progress = await progressByVideo(
    page.filter((v) => v.status === 'processing').map((v) => v.id),
  );
  const items = await Promise.all(
    page.map(async (v) => {
      const pub = await toPublicVideo(v, channelMap.get(v.channelId));
      const p = progress.get(v.id);
      return p !== undefined ? { ...pub, processingProgress: p } : pub;
    }),
  );
  return {
    items,
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}
