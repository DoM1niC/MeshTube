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
  type SQL,
} from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type {
  SensitiveType,
  CreateVideoRequest,
  PublicVideo,
  UpdateVideoRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { parseStoredStoryboard } from '../lib/storyboard.js';
import {
  channels,
  follows,
  playlistItems,
  remoteActors,
  remoteVideos,
  videoCollaborators,
  videos,
  videoTags,
  tags,
  watchHistory,
} from '../db/schema.js';
import type { DbRemoteActor, DbRemoteVideo } from './federation.js';
import { ApiError } from '../lib/errors.js';
import { isChannelLive } from '../lib/liveState.js';
import { currentViewer } from '../lib/requestContext.js';
import { sqlRandom } from '../lib/sqlRandom.js';
import { filterEq, filterIn } from '../lib/sqlFilter.js';
import { resolveRemoteHls } from './remoteMediaHosts.js';
import { categoryExists, categoryRefFor, findCategoryBySlug } from './categories.js';
import { ensureInterestSeed, interestScoreSql, remoteInterestScoreSql } from './interests.js';
import {
  feedSessionId,
  hardCooldownExclusionSql,
  impressionPenaltySql,
  lastSeenSql,
  pruneImpressions,
  recentlyWatchedExclusionSql,
  recordImpressions,
  resumeFeedSession,
  rotatedSessionId,
  servedPageIds,
  sessionExclusionSql,
  watchedPenaltySql,
  type FeedSurface,
} from './feedMemory.js';
import { CANDIDATE_LIMITS, feedCandidateIds, popularVideoIds } from './feedCandidates.js';
import { hiddenFeedFiltersByUserId, userHiddenExclusion } from './hiddenFeed.js';
import { blockedChannelExclusion, blockedChannelIds, blockedRemoteActorIds } from './blocks.js';
import { canViewChannel, channelViewableSql, type Viewer } from './channelAccess.js';
import { canViewVideoByAudience, videoAudienceListSql } from './videoAudience.js';
import { assertChannelEditor, findChannelById, type DbChannel } from './channels.js';
import { acceptedCollaboratorsFor, isVideoCollabEditor } from './collaborations.js';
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
  return (await getTagsForVideos([videoId])).get(videoId) ?? [];
}

/** Tags einer ganzen Liste in EINER Abfrage (Video-ID → sortierte Namen). */
async function getTagsForVideos(videoIds: readonly string[]): Promise<Map<string, string[]>> {
  const byVideo = new Map<string, string[]>();
  if (videoIds.length === 0) return byVideo;
  const rows = await db
    .select({ videoId: videoTags.videoId, name: tags.name })
    .from(videoTags)
    .innerJoin(tags, eq(videoTags.tagId, tags.id))
    .where(inArray(videoTags.videoId, [...new Set(videoIds)]))
    .all();
  for (const r of rows) {
    const list = byVideo.get(r.videoId) ?? [];
    list.push(r.name);
    byVideo.set(r.videoId, list);
  }
  for (const list of byVideo.values()) list.sort();
  return byVideo;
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
export function sensitiveExclusion(hidden: SensitiveType[]) {
  return hidden.length > 0
    ? [or(isNull(videos.sensitiveType), notInArray(videos.sensitiveType, hidden))!]
    : [];
}

export async function toPublicVideo(video: DbVideo, channel?: DbChannel): Promise<PublicVideo> {
  return (await toPublicVideos([{ video, channel }]))[0]!;
}

/**
 * Eine LISTE von Videos serialisieren — mit fester Zahl an Abfragen statt
 * mehreren je Video: Kanäle, Tags und Mitwirkende kommen in je einer, die
 * Gäste-Prüfung der Mediendateien rechnet aus den schon geladenen Datensätzen.
 * Vorher stellte die Startseite mit 24 Videos 49 (Cache warm) bis 193 Abfragen
 * (kalt), und libsql hält bei jeder den ganzen Server an. Listen IMMER hierüber,
 * nie per `Promise.all(rows.map(toPublicVideo))`.
 */
export async function toPublicVideos(
  entries: readonly { video: DbVideo; channel?: DbChannel }[],
): Promise<PublicVideo[]> {
  if (entries.length === 0) return [];
  const videoIds = entries.map((e) => e.video.id);
  const missingChannels = [
    ...new Set(entries.filter((e) => !e.channel).map((e) => e.video.channelId)),
  ];
  const loaded = missingChannels.length
    ? await db.select().from(channels).where(inArray(channels.id, missingChannels)).all()
    : [];
  const channelById = new Map(loaded.map((c) => [c.id, c]));
  const resolved = entries.map((e) => ({
    video: e.video,
    channel: e.channel ?? channelById.get(e.video.channelId)!,
  }));
  const tagsByVideo = await getTagsForVideos(videoIds);
  const collaboratorsByVideo = await acceptedCollaboratorsFor(videoIds);
  // Nur vorbelegen, wo videoMediaUrl() gleich wirklich fragt (Standbild da oder
  // fertig): Ein Entwurf ohne Dateien hinterließe sonst ein „nein" im Cache,
  // und wird er fertig, bekämen Gäste bis zu 60 s lang 404.
  // Dynamischer Import: mediaAccess → videos wäre sonst ein Zyklus
  const { primeVideoMediaAccess } = await import('./mediaAccess.js');
  await primeVideoMediaAccess(
    resolved.filter(({ video }) => video.thumbnailPath !== null || video.status === 'ready'),
  );
  const settings = await getSettings();
  return Promise.all(
    resolved.map(({ video, channel }) =>
      buildPublicVideo(video, channel, {
        settings,
        tags: tagsByVideo.get(video.id) ?? [],
        collaborators: collaboratorsByVideo.get(video.id) ?? [],
      }),
    ),
  );
}

async function buildPublicVideo(
  video: DbVideo,
  ch: DbChannel,
  loaded: {
    settings: Awaited<ReturnType<typeof getSettings>>;
    tags: string[];
    collaborators: PublicVideo['collaborators'];
  },
): Promise<PublicVideo> {
  const { settings } = loaded;
  // videoMediaUrl() entscheidet pro Datei, ob sie öffentlich (cachebar, ohne
  // Token) oder geschützt (mit kurzlebigem Token) ausgeliefert wird — und fragt
  // dafür den Wächter selbst. Eine Heuristik hier wäre falsch: Kreis-Freigaben
  // in öffentlichen Kanälen fielen sonst durch.
  const storyboard = video.status === 'ready' ? parseStoredStoryboard(video.storyboard) : null;
  const [thumbnailUrl, previewUrl, hlsUrl, storyboardUrl] = await Promise.all([
    videoMediaUrl(video.thumbnailPath, video.id),
    video.status === 'ready'
      ? videoMediaUrl(`videos/${video.id}/thumbs/preview.webp`, video.id)
      : null,
    video.status === 'ready' ? videoMediaUrl(video.hlsPath, video.id) : null,
    storyboard ? videoMediaUrl(`videos/${video.id}/${storyboard.path}`, video.id) : null,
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
    // Vorschaubilder beim Spulen (Bildstreifen, vom Runner erzeugt bzw. nachgerüstet)
    storyboard:
      storyboard && storyboardUrl
        ? {
            url: storyboardUrl,
            tileWidth: storyboard.tileWidth,
            tileHeight: storyboard.tileHeight,
            columns: storyboard.columns,
            rows: storyboard.rows,
            count: storyboard.count,
            intervalSeconds: storyboard.intervalSeconds,
          }
        : null,
    hlsUrl,
    views: video.views,
    likes: video.likesCount,
    dislikes: video.dislikesCount,
    commentsCount: video.commentsCount,
    createdAt: video.createdAt,
    publishedAt: video.publishedAt,
    tags: loaded.tags,
    category: await categoryRefFor(video.categoryId),
    downloadEnabled: video.downloadEnabled,
    hasChatReplay: video.liveStreamId !== null && video.liveStartedAt !== null,
    downloadable: mayDownloadVideo(video, ch, currentViewer(), settings),
    collaborators: loaded.collaborators,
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

/**
 * Darf `viewer` das Original herunterladen? Der Kanal-Inhaber immer — es ist seine
 * Datei —, alle anderen nur bei Instanz- UND Uploader-Schalter. Gilt für das Flag
 * `downloadable` und für `GET /videos/:id/download`; der /media-Wächter
 * (`canReadVideoMedia`) lässt dazu noch die Moderation an die Datei.
 */
export function mayDownloadVideo(
  video: Pick<DbVideo, 'originalPath' | 'downloadEnabled'>,
  channel: Pick<DbChannel, 'userId'>,
  viewer: Pick<DbUser, 'id'> | null,
  settings: { downloadsEnabled: boolean },
): boolean {
  if (video.originalPath === null) return false;
  if (viewer !== null && channel.userId === viewer.id) return true;
  return settings.downloadsEnabled && video.downloadEnabled;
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
  const pub = await toPublicVideo(video, channel);
  // Läuft die Verarbeitung, gehört der Runner-Fortschritt dazu — die Watch-Seite
  // zeigt ihn live. Nicht-fertige Videos sieht ohnehin nur Inhaber/Moderation.
  if (video.status === 'processing') {
    const { progressByVideo } = await import('./transcodeJobs.js');
    const progress = (await progressByVideo([video.id])).get(video.id);
    if (progress !== undefined) return { ...pub, processingProgress: progress };
  }
  return pub;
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

  // updatedAt bei JEDER Metadaten-Änderung mitschreiben: Remote-Instanzen
  // übernehmen ein Update nur, wenn das AP-Feld `updated` neuer ist als ihre
  // Kopie.
  if (Object.keys(fields).length > 0 || derivedIsShort !== undefined) {
    await db
      .update(videos)
      .set({
        ...fields,
        ...(derivedIsShort !== undefined ? { isShort: derivedIsShort } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(videos.id, video.id));
  }
  if (newTags !== undefined) {
    await setVideoTags(video.id, newTags);
    await db.update(videos).set({ updatedAt: Date.now() }).where(eq(videos.id, video.id));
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
    throw new ApiError(400, 'CLIP_TOO_LONG', 'Ein Short darf höchstens {max} Sekunden lang sein.', {
      max: shortMaxSeconds,
    });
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

/**
 * Alle fehlgeschlagenen Videos löschen (Admin → Runner, „Alle löschen").
 *
 * Gegenstück zu requeueAllFailedVideos — für Importe, die dauerhaft scheitern
 * (Quelle weg, Geoblock) und die Liste nur zumüllen. Läuft je Video über
 * deleteVideo, damit Mediendateien, Suchindex, Playlist-Einträge und ggf. die
 * Föderations-Löschung denselben Weg gehen wie beim Einzelfall.
 */
export async function deleteAllFailedVideos(
  user: DbUser,
): Promise<{ deleted: number; skipped: number }> {
  const rows = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.status, 'failed'))
    .all();
  let deleted = 0;
  let skipped = 0;
  for (const { id } of rows) {
    try {
      await deleteVideo(user, id);
      deleted++;
    } catch {
      skipped++;
    }
  }
  return { deleted, skipped };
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
    // …samt der kleinen Varianten (?w=), die sonst verwaist liegen blieben
    const { deleteThumbVariants } = await import('./thumbVariants.js');
    await deleteThumbVariants(video.thumbnailPath);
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

  // NUR fertige Videos — auch für den Inhaber. Die Kanalseite ist die
  // Zuschauer-Sicht; wartende/laufende/fehlgeschlagene Verarbeitungen gehören
  // ins Studio. Sonst füllt ein laufender Kanal-Import die Seite mit dutzenden
  // „Import: …"-Platzhaltern ohne Bild, die niemand abspielen kann.
  // Einstieg über den Kanal — „fertig" nur als Filter (lib/sqlFilter.ts)
  const conditions = [channelMatch, filterEq(videos.status, 'ready')];
  if (!isOwner) {
    conditions.push(
      // öffentlich — plus Kreis-Videos, für die dieser Zuschauer freigegeben ist
      videoAudienceListSql(viewer),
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
  // Cursor = Offset (wie in den Admin-Listen). Vorher lief Neueste/Älteste über
  // ein striktes lt/gt auf createdAt OHNE eindeutigen Tiebreaker: Importe legen
  // Videos in einer engen Schleife an, mehrere teilen sich dieselbe Millisekunde
  // — alle Zeilen mit dem createdAt der Seitengrenze fielen dann aus JEDER
  // folgenden Seite raus und waren dauerhaft unerreichbar. id als letzter
  // Sortierschlüssel macht die Reihenfolge eindeutig.
  const offset = opts.cursor ?? 0;

  const order =
    sort === 'popular'
      ? [desc(videos.views), desc(videos.createdAt), desc(videos.id)]
      : sort === 'oldest'
        ? [asc(videos.createdAt), asc(videos.id)]
        : [desc(videos.createdAt), desc(videos.id)];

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
  const items = await toPublicVideos(
    page.map((v) => ({ video: v, channel: v.channelId === channel.id ? channel : undefined })),
  );
  return { items, nextCursor: rows.length > limit ? offset + limit : null };
}

/**
 * Das nächste Video DIESES Kanals nach `afterId` — in der Reihenfolge der
 * Kanalseite. Damit spielt die Watch-Seite einen Kanal von der angetippten
 * Stelle an durch, egal wie viele Videos er hat.
 *
 * Vorher lud sie schlicht die erste Seite der Kanalliste und suchte das
 * laufende Video darin: Wer Video 30 von 200 öffnete, fand sich nicht wieder
 * (`idx < 0`) und landete nach dem Abspann sofort in den Empfehlungen — obwohl
 * der halbe Kanal noch offen war.
 *
 * Am Kanalende gibt es bewusst KEINEN Umlauf (anders als beim Shorts-Swipe):
 * Die Watch-Seite kennt keinen Einstiegspunkt, ein Umlauf liefe also endlos im
 * Kreis, statt in die Empfehlungen überzugehen.
 */
export async function findNextChannelVideo(
  channel: DbChannel,
  viewer: DbUser | null,
  opts: { afterId: string; type?: 'video' | 'short'; sort?: ChannelFeedSort },
): Promise<PublicVideo | null> {
  const sort = opts.sort ?? 'newest';
  const conditions = await channelVideoConditions(channel, viewer);
  if (!conditions) return null;
  if (opts.type === 'short') conditions.push(eq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(eq(videos.isShort, false));

  const anchor = await db
    .select()
    .from(videos)
    .where(and(...conditions, eq(videos.id, opts.afterId)))
    .get();
  if (!anchor) return null;

  const next = await db
    .select()
    .from(videos)
    .where(and(...conditions, anchorSideSql(sort, anchor, 'after')))
    .orderBy(...channelSortOrder(sort))
    .limit(1)
    .get();
  if (!next) return null;
  // Collab-Videos behalten ihren echten Haupt-Kanal (nicht diesen Mit-Kanal)
  return toPublicVideo(next, next.channelId === channel.id ? channel : undefined);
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
  const items = await toPublicVideos(page);
  const last = page[page.length - 1]?.video;
  return {
    items,
    nextCursor: rows.length > limit && last ? (last.publishedAt ?? last.createdAt) : null,
  };
}

// ── Personalisierte / gefilterte Feeds (nur eingeloggte Nutzer) ──────────

/**
 * Was den Einstieg in eine Feed-Abfrage vorgibt (lib/sqlFilter.ts):
 * - 'feed': der Feed-Index über Sichtbarkeit, Status und Art;
 * - 'list': eine Liste (Kandidaten, Verlauf, ein Kanal) — die Feed-Bedingungen
 *   sind nur FILTER, sonst läse der Planer über den breiten Feed-Index den
 *   ganzen Katalog statt der Liste;
 * - 'channels': Kanäle + Art über videos_channel_kind_idx — die Art bleibt
 *   Index-Spalte, Sichtbarkeit und Status sind Filter.
 */
type EntryPoint = 'feed' | 'list' | 'channels';

// Gemeinsame Grundbedingungen: öffentlich, fertig, veröffentlicht, Kanal nicht
// gesperrt. type steuert Video vs. Short (Default: Videos, keine Shorts).
function baseFeedConditions(
  now: number,
  opts?: {
    type?: 'video' | 'short';
    hidden?: SensitiveType[];
    blockedIds?: string[];
    viewer?: Viewer;
    entry?: EntryPoint;
  },
) {
  const entry = opts?.entry ?? 'feed';
  const is = entry === 'feed' ? eq : filterEq;
  const isKind = entry === 'list' ? filterEq : eq;
  return [
    is(videos.visibility, 'public'),
    is(videos.status, 'ready'),
    isKind(videos.isShort, opts?.type === 'short'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts?.viewer ?? null),
    ...sensitiveExclusion(opts?.hidden ?? []),
    ...blockedChannelExclusion(opts?.blockedIds ?? []),
  ];
}

// Höchstzahl Kanäle in einer IN-Liste (SQLite-Parameterlimit sicher unterschreiten)
const MAX_FEED_CHANNELS = 1000;

// Bis zu so vielen abonnierten Videos einer Art liest der Abo-Feed sie direkt
// über die Kanäle; darüber findet der Feed-Index die neuesten schneller.
const SPARSE_SUBSCRIPTION_VIDEOS = 5000;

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
    // Reihen-Modus: aus einem größeren Fenster nach Kanal-Vielfalt mischen
    arrangeFor?: string;
  },
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  // Im Reihen-Modus braucht die Mischung Auswahl: ohne größeres Fenster lägen
  // in den Kandidaten schon nur die Videos des fleißigsten Kanals.
  const fetchLimit = opts.arrangeFor ? Math.min(limit * 6, 120) : limit;
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  // Einstieg nach Dichte: Nur über den Feed-Index lief ein Abo auf einen
  // kleinen, stillen Kanal den ganzen Katalog ab, bis es genug fand (100 000
  // Videos: 19 ms) — ebenso die Shorts-Reihe, wenn die Abos kaum Shorts haben.
  // Wenige abonnierte Videos der Art liest deshalb videos_channel_kind_idx
  // direkt; gezählt wird nur im Index und höchstens bis zur Schwelle.
  const subscribed = db
    .select({ one: sql<number>`1`.as('one') })
    .from(videos)
    .where(and(inArray(videos.channelId, channelIds), eq(videos.isShort, opts.type === 'short')))
    .limit(SPARSE_SUBSCRIPTION_VIDEOS + 1)
    .as('subscribed');
  const counted = await db
    .select({ n: sql<number>`count(*)` })
    .from(subscribed)
    .get();
  const sparse = Number(counted?.n ?? 0) <= SPARSE_SUBSCRIPTION_VIDEOS;
  const conditions = [
    ...baseFeedConditions(now, {
      type: opts.type,
      hidden: opts.hidden,
      blockedIds: opts.blockedIds,
      viewer: opts.viewer,
      entry: sparse ? 'channels' : 'feed',
    }),
    // Bei vielen dagegen nur als Filter — sonst wählte der Planer die Kanäle
    sparse ? inArray(videos.channelId, channelIds) : filterIn(videos.channelId, channelIds),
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
    .limit(fetchLimit + 1)
    .all();

  if (opts.arrangeFor) {
    const candidates = rows.slice(0, fetchLimit);
    const seenRows =
      candidates.length > 0
        ? await db
            .select({ videoId: watchHistory.videoId })
            .from(watchHistory)
            .where(
              and(
                eq(watchHistory.userId, opts.arrangeFor),
                inArray(
                  watchHistory.videoId,
                  candidates.map((r) => r.video.id),
                ),
              ),
            )
            .all()
        : [];
    // Rotation pro Anfrage. Ein Zeittakt (erst: 5 Minuten) war zu träge —
    // innerhalb des Fensters lieferte jedes Neuladen exakt dieselbe Reihe, und
    // ein Takt weiter verschob sich alles nur um eine Position. Wer neu lädt,
    // will etwas anderes sehen; die Kandidatenmenge ist ohnehin auf die
    // neuesten `fetchLimit` begrenzt, es kann also nichts Altes hochkommen.
    const rotation = Math.floor(Math.random() * 1_000_000);
    const arranged = arrangeSubscriptionRow(
      candidates,
      limit,
      new Set(seenRows.map((r) => r.videoId)),
      rotation,
    );
    return {
      items: await toPublicVideos(arranged),
      // Eine gemischte Reihe lädt nicht nach — ein Cursor auf publishedAt wäre
      // hier schlicht gelogen.
      nextCursor: null,
    };
  }

  const page = rows.slice(0, limit);
  const items = await toPublicVideos(page);
  const last = page[page.length - 1]?.video;
  return {
    items,
    nextCursor: rows.length > limit && last ? (last.publishedAt ?? last.createdAt) : null,
  };
}

/**
 * Zusammenstellung der Abo-REIHEN (Shorts-Karussell auf Startseite und /abos).
 * Chronologisch pur ist dort wertlos: Ein Kanal, der zehn Shorts am Stück
 * hochlädt, belegt alle Kacheln, und weil sich an „neueste zuerst" nichts
 * ändert, steht bei jedem Aufruf exakt dasselbe da.
 *
 * Deshalb aus einem größeren Frische-Fenster mischen:
 *  1. schon Gesehenes nach hinten (echtes Signal aus dem Verlauf),
 *  2. reihum je einen Short pro Kanal (Round Robin) — das bricht die Dominanz,
 *  3. innerhalb eines Kanals rotieren, damit nicht immer dieselben oben liegen.
 *
 * Bewusst OHNE feed_impressions: Diese Tabelle gehört der Sitzungslogik des
 * Shorts-Swipe-Feeds, und `recordImpressions` überschreibt surface/sessionId —
 * eine Startseiten-Reihe würde damit die Sitzungs-Exklusion des Swipe-Feeds
 * aushebeln und dort Duplikate erzeugen.
 */
function arrangeSubscriptionRow(
  rows: { video: DbVideo; channel: DbChannel }[],
  limit: number,
  seenIds: Set<string>,
  rotation: number,
): { video: DbVideo; channel: DbChannel }[] {
  // Nach Kanal gruppieren, Reihenfolge der Kanäle = Frische ihres neuesten Videos
  const byChannel = new Map<string, { video: DbVideo; channel: DbChannel }[]>();
  for (const row of rows) {
    const list = byChannel.get(row.channel.id);
    if (list) list.push(row);
    else byChannel.set(row.channel.id, [row]);
  }

  // Ungesehenes zuerst; dahinter das Gesehene (fällt raus, sobald genug da ist).
  // Der Rotationsversatz sorgt dafür, dass bei einem Kanal mit vielen Shorts
  // nicht immer dieselben drei vorne stehen.
  const queues = [...byChannel.values()].map((list) => {
    const unseen = list.filter((r) => !seenIds.has(r.video.id));
    const seen = list.filter((r) => seenIds.has(r.video.id));
    const pool = unseen.length > 0 ? unseen : seen;
    const offset = pool.length > 1 ? rotation % pool.length : 0;
    const rotated = [...pool.slice(offset), ...pool.slice(0, offset)];
    return unseen.length > 0 ? [...rotated, ...seen] : rotated;
  });

  // Kanäle selbst rotieren — sonst führt immer derselbe Kanal die Reihe an
  if (queues.length > 1) {
    const start = rotation % queues.length;
    queues.push(...queues.splice(0, start));
  }

  // Round Robin: erst je einer pro Kanal, dann die zweite Runde …
  const picked: { video: DbVideo; channel: DbChannel }[] = [];
  let round = 0;
  while (picked.length < limit) {
    let placed = false;
    for (const queue of queues) {
      const next = queue[round];
      if (!next) continue;
      picked.push(next);
      placed = true;
      if (picked.length >= limit) break;
    }
    if (!placed) break; // alle Warteschlangen erschöpft
    round++;
  }
  return picked;
}

// „Abonnements": nur Videos abonnierter lokaler Kanäle
export async function listSubscribedFeed(
  userId: string,
  opts: {
    cursor?: number;
    limit?: number;
    type?: 'video' | 'short';
    /**
     * Reihen-Modus (Shorts-Karussell): Kanal-Vielfalt + Rotation statt strikt
     * chronologisch. NUR für Flächen ohne Nachladen — die Cursor-Paginierung
     * des Abo-Grids setzt auf `publishedAt` auf und bräche, sobald die
     * Reihenfolge davon abweicht.
     */
    arrange?: boolean;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const channelIds = await subscribedChannelIds(userId);
  if (channelIds.length === 0) return { items: [], nextCursor: null };
  // type steuert Video- vs. Short-Feed: Abo-Videos (Default) getrennt von
  // Abo-Shorts (type=short) — wie die Video/Shorts-Trennung auf der Startseite.
  // Abo-Listen sind Start-Flächen → Discovery-Regel der Instanz greift zusätzlich.
  const { arrange, ...rest } = opts;
  return feedByChannels(channelIds, {
    ...rest,
    hidden: mergeSensitiveTypes(
      await hiddenSensitiveTypesByUserId(userId),
      await discoveryHiddenTypes(),
    ),
    blockedIds: await blockedChannelIds(userId),
    // Personalisierter Feed → als der Nutzer selbst filtern (nicht als Admin)
    viewer: { id: userId, role: 'user' },
    // Mischen nur in der Reihe, und nie mitten in einer laufenden Paginierung
    arrangeFor: arrange && !opts.cursor ? userId : undefined,
  });
}

// „Für dich" (Startseite): dieselbe Ranking-Maschine wie der Shorts-Feed, nur
// mit ruhigeren Gewichten. Die Kandidatenmenge ist NICHT mehr auf abonnierte/
// gelikte Kanäle beschränkt — sonst könnte ein Tag-/Kategorie-Interesse nie ein
// Video eines unbekannten Kanals nach vorne holen, und genau das ist der Sinn
// eines Empfehlungsfeeds. Fertig Geschautes bleibt komplett draußen.
export async function listPersonalizedFeed(
  userId: string,
  opts: {
    cursor?: number;
    limit?: number;
    session?: string;
    page?: number;
    category?: string;
  } = {},
): Promise<RankedPage> {
  return rankedFeed({
    userId,
    kind: 'video',
    surface: 'home',
    // Discovery-Fläche → die Instanz-Regel „sexuell/gewalttätig ausblenden" greift.
    discovery: true,
    page: opts.page ?? opts.cursor ?? 1,
    limit: Math.min(opts.limit ?? 24, 50),
    session: opts.session,
    category: opts.category,
  });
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
        // Einstieg über den Verlauf des Nutzers — sonst las der Planer über den
        // Feed-Index alle öffentlichen Videos (100 000 Videos: 28 ms)
        ...baseFeedConditions(now, {
          hidden: await hiddenSensitiveTypesByUserId(userId),
          blockedIds: await blockedChannelIds(userId),
          viewer: { id: userId, role: 'user' },
          entry: 'list',
        }),
      ),
    )
    .orderBy(desc(watchHistory.watchedAt))
    .limit(60)
    .all();
  const items = (await toPublicVideos(rows)).map((pub, i) => ({
    ...pub,
    watchedSeconds: rows[i]!.watched,
  }));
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

// ── Gemeinsame Ranking-Maschine für „Für dich" + Shorts-Swipe ─────────────
//
// Warum ein Umbau nötig war: der alte Shorts-Feed sortierte mit `random()` und
// paginierte mit OFFSET. Bei jedem Nachladen wurde die Reihenfolge neu
// gewürfelt — „ab Position 24" war dann kein Weiterblättern, sondern ein
// Zufallsschnitt in eine ANDERE Permutation. Deshalb kamen Shorts doppelt und
// andere gar nicht. Außerdem galt ein Short schon als „gesehen", sobald der
// View-Ping lief; wer weiterwischte, bevor der Ping feuerte, bekam denselben
// Short sofort wieder.
//
// Jetzt: mengenbasierte Paginierung über das Auslieferungs-Gedächtnis
// (services/feedMemory.ts) + gewichtetes Interessenprofil
// (services/interests.ts). Seite k+1 sind die besten Kandidaten, die in dieser
// Sitzung noch nicht ausgeliefert wurden — Duplikate sind strukturell
// unmöglich, egal wie sortiert wird.

export type RankedPage = {
  items: PublicVideo[];
  nextCursor: number | null;
  /** Sitzungs-ID, die der Client beim Nachladen zurückschicken muss. */
  session: string;
  /**
   * Nur beim Kanal-Einstieg: Position im Kanal-Lauf für die nächste Seite.
   * `null` heißt „der Kanal ist durch" — ab da laufen die normalen
   * Empfehlungen, und der Client legt den Kanal-Kontext ab.
   */
  channelCursor: number | null;
};

type RankKind = 'video' | 'short';

type RankWeights = {
  /** Streuung: Rangwerte innerhalb eines Fensters gelten als gleichwertig. */
  bucket: number;
  /** Bonus für frisch Veröffentlichtes: [< 2 Tage, < 7 Tage, < 30 Tage] */
  freshness: [number, number, number];
  /** Anteil der Seite, der bewusst OHNE Profiltreffer besetzt wird (Prozent). */
  explorePercent: number;
  /** Wie viele Videos desselben Kanals höchstens direkt hintereinander. */
  maxSameChannelInARow: number;
};

// Der Swipe-Feed darf sprunghafter sein als die Startseite: gröbere Rang-Fenster
// (mehr Durchmischung) und ein höherer Entdeckungsanteil.
const WEIGHTS: Record<'shorts' | 'home', RankWeights> = {
  shorts: { bucket: 250, freshness: [450, 250, 80], explorePercent: 25, maxSameChannelInARow: 2 },
  home: { bucket: 150, freshness: [450, 250, 80], explorePercent: 15, maxSameChannelInARow: 2 },
};

/** Kandidatenfenster für Pass 1 — hält die Query auf großen Instanzen billig. */
const CANDIDATE_WINDOW_MS = 365 * 86_400_000;

// Bereits reagiert (Like/Dislike)? Dann ist das Video „abgehakt" und muss nicht
// erneut ganz oben stehen — unabhängig davon, ob es im Verlauf steht.
function reactedPenaltySql(userId: string): SQL<number> {
  return sql<number>`(case when exists (select 1 from video_reactions vr
      where vr.user_id = ${userId} and vr.video_id = ${videos.id}) then 800 else 0 end)`;
}

// Zuletzt wirklich vor Augen gehabt — der spätere Zeitpunkt aus Wiedergabe-
// verlauf (View-Ping) und Feed-Gedächtnis (durchgewischt). 0 = noch nie.
// Sorgt innerhalb gleichwertiger Rang-Fenster für Rotation: am längsten nicht
// Gesehenes zuerst. Genau in dieser Reihenfolge kommen Wiederholungen zurück,
// wenn nichts Neues mehr da ist. (CASE statt max() — PostgreSQL kennt kein
// skalares max, siehe Phase 9.)
function lastTouchedSql(userId: string): SQL<number> {
  const watched = sql<number>`coalesce((select wh.watched_at from watch_history wh
      where wh.user_id = ${userId} and wh.video_id = ${videos.id}), 0)`;
  const seen = lastSeenSql(userId);
  return sql<number>`(case when ${watched} > ${seen} then ${watched} else ${seen} end)`;
}

type Candidate = {
  video: DbVideo;
  channel: DbChannel;
  interest: number;
  /** Rang-Fenster (`rang / bucket`) — zum Zusammenführen zweier Query-Läufe. */
  bucket: number;
  /** Zuletzt wirklich vor Augen gehabt (0 = nie) — Rotation innerhalb des Fensters. */
  touched: number;
};

/**
 * Föderiertes Gegenstück zu `Candidate`.
 *
 * Bewusst ein EIGENER Typ statt eines aufgebohrten `Candidate`: `remote_videos`
 * teilt mit `videos` kaum eine Spalte (kein channel_id, keine Tags, keine
 * Kategorie, kein Status), und die Rang-Terme lassen sich nicht in einer
 * gemeinsamen SQL-Anweisung ausdrücken, ohne beide Seiten zu verbiegen. Die
 * Zusammenführung passiert deshalb in TS — siehe `weaveRemote`.
 */
type RemoteCandidate = {
  video: DbRemoteVideo;
  actor: DbRemoteActor;
  bucket: number;
  touched: number;
};

/** Ein Platz auf der fertigen Seite — lokal oder föderiert. */
type FeedEntry = { kind: 'local'; c: Candidate } | { kind: 'remote'; c: RemoteCandidate };

/**
 * Höchstanteil föderierter Einträge auf einer Seite des Swipe-Feeds.
 *
 * Warum überhaupt eine Quote und keine gemeinsame Rangfolge: Eine Instanz, die
 * ein paar PeerTube-Kanäle abonniert, hat schnell ein Vielfaches an fremden
 * Videos gegenüber eigenen. Gleichberechtigt gerankt verdrängte das die lokalen
 * Inhalte fast vollständig — der eigene Feed der Instanz wäre dann überwiegend
 * fremd. Innerhalb ihres Anteils konkurrieren die föderierten Videos aber sehr
 * wohl nach Rang, nicht nach Datum.
 */
const REMOTE_FEED_SHARE = 0.3;

// ── Kanal-Lauf (Einstieg über eine Kanalseite) ────────────────────────────
//
// Wer ein Short auf einer Kanalseite antippt, will DIESEN Kanal sehen — und
// zwar vollständig und in der Reihenfolge, die auf der Kanalseite stand. Der
// Kanal-Teil des Feeds ist deshalb bewusst weder gerankt noch mengenbasiert:
// Er läuft mit fester Sortierung über OFFSET, beginnt HINTER dem Short, mit dem
// der Lauf gestartet ist (`anchorId`), und läuft am Listenende auf den Anfang
// um. Erst wenn wirklich alle Videos des Kanals durch sind, meldet er
// `nextCursor: null` und die normalen Empfehlungen übernehmen.
//
// Warum nicht wie bisher über das Ranking mit Sitzungs-Gedächtnis: Dessen
// Ausschlüsse (Sitzung, „kürzlich ausgeliefert", Wiedervorlage-Pausen) sind für
// Empfehlungen genau richtig, für einen gezielten Kanal-Einstieg aber fatal —
// wer denselben Kanal vor einer Stunde schon im Feed hatte, landete nach ein
// paar Shorts wieder im globalen Zufallsfeed. Dazu kommt: Pass 3 darf die
// Sitzung rotieren, womit die Sitzungs-Sperre ohnehin wertlos wird, und die
// Rang-Sortierung hat mit der Reihenfolge der Kanalseite nichts zu tun.

export type ChannelFeedSort = 'newest' | 'popular' | 'oldest';

/** Sortierung des Kanal-Laufs — dieselbe wie auf der Kanalseite (`listChannelVideos`). */
function channelSortOrder(sort: ChannelFeedSort): SQL[] {
  return sort === 'popular'
    ? [desc(videos.views), desc(videos.createdAt), desc(videos.id)]
    : sort === 'oldest'
      ? [asc(videos.createdAt), asc(videos.id)]
      : [desc(videos.createdAt), desc(videos.id)];
}

/**
 * „Steht in dieser Sortierung VOR bzw. NACH dem Anker". Daraus wird einmal
 * dessen Position in der Liste gezählt (`before`) und einmal der direkte
 * Nachfolger gesucht (`after`). Die Bedingung muss die Sortierschlüssel exakt
 * spiegeln — inklusive `id` als Tiebreaker, sonst zeigt der Offset daneben und
 * Videos derselben Millisekunde (Kanal-Import!) fallen durchs Raster.
 */
function anchorSideSql(sort: ChannelFeedSort, anchor: DbVideo, side: 'before' | 'after'): SQL {
  // In einer absteigenden Sortierung liegt „davor" beim GRÖSSEREN Wert.
  const ahead = (sort === 'oldest') === (side === 'after');
  const cmp = ahead ? gt : lt;
  const byTime = or(
    cmp(videos.createdAt, anchor.createdAt),
    and(eq(videos.createdAt, anchor.createdAt), cmp(videos.id, anchor.id)),
  )!;
  if (sort !== 'popular') return byTime;
  return or(cmp(videos.views, anchor.views), and(eq(videos.views, anchor.views), byTime))!;
}

export type ChannelRunOptions = {
  channelId: string;
  sort: ChannelFeedSort;
  /** Short/Video, mit dem der Lauf begonnen hat — es läuft bereits und kommt nicht noch einmal. */
  anchorId?: string;
  /** Wie viele Einträge dieses Laufs schon ausgeliefert wurden. */
  cursor: number;
  limit: number;
  /** Sichtbarkeits-Basis des jeweiligen Feeds (public/ready/veröffentlicht/…). */
  conditions: SQL[];
};

/** Eine Seite des Kanal-Laufs. `nextCursor: null` = der Kanal ist durch. */
export type ChannelRunPage = {
  rows: Array<{ video: DbVideo; channel: DbChannel }>;
  nextCursor: number | null;
};

async function channelRunPage(opts: ChannelRunOptions): Promise<ChannelRunPage> {
  const base = [...opts.conditions, eq(videos.channelId, opts.channelId)];
  const joined = () =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(videos)
      .innerJoin(channels, eq(videos.channelId, channels.id));

  const total = Number(
    (
      await joined()
        .where(and(...base))
        .get()
    )?.n ?? 0,
  );
  if (total === 0) return { rows: [], nextCursor: null };

  // Ohne Anker beginnt der Lauf am Listenanfang. Mit Anker beginnt er dahinter
  // und ist um genau diesen einen Eintrag kürzer — der läuft ja gerade.
  let start = 0;
  let length = total;
  const anchor = opts.anchorId
    ? await db
        .select({ video: videos })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base, eq(videos.id, opts.anchorId)))
        .get()
    : undefined;
  if (anchor) {
    const before = Number(
      (
        await joined()
          .where(and(...base, anchorSideSql(opts.sort, anchor.video, 'before')))
          .get()
      )?.n ?? 0,
    );
    start = (before + 1) % total;
    length = total - 1;
  }

  const cursor = Math.max(0, Math.trunc(opts.cursor));
  if (cursor >= length) return { rows: [], nextCursor: null };

  const take = Math.min(opts.limit, length - cursor);
  const order = channelSortOrder(opts.sort);
  const slice = (offset: number, count: number) =>
    db
      .select({ video: videos, channel: channels })
      .from(videos)
      .innerJoin(channels, eq(videos.channelId, channels.id))
      .where(and(...base))
      .orderBy(...order)
      .limit(count)
      .offset(offset)
      .all();

  const rows = await slice((start + cursor) % total, take);
  // Am Listenende umlaufen: der Lauf soll ALLE Videos des Kanals zeigen, also
  // auch die, die vor dem Einstiegspunkt stehen.
  if (rows.length < take) rows.push(...(await slice(0, take - rows.length)));
  const next = cursor + rows.length;
  return { rows, nextCursor: rows.length > 0 && next < length ? next : null };
}

export type RankedFeedOptions = {
  userId: string;
  kind: RankKind;
  surface: FeedSurface;
  /** Vom Client mitgeschickte Sitzung — fehlt beim Einstieg (`resumeFeedSession`). */
  session?: string;
  page: number;
  limit: number;
  discovery: boolean;
  category?: string;
  /**
   * Einstieg über eine Kanalseite: erst DIESEN Kanal VOLLSTÄNDIG durchspielen,
   * danach ganz normal weiterempfehlen. Wer gezielt auf ein Short eines Kanals
   * tippt, will die restlichen Shorts dieses Kanals sehen — nicht nach fünf
   * Wischern wieder den globalen Zufallsfeed.
   */
  channelId?: string;
  /** Reihenfolge des Kanal-Laufs — dieselbe wie auf der Kanalseite. */
  channelSort?: ChannelFeedSort;
  /** Video, mit dem der Kanal-Lauf begonnen hat (der Lauf setzt dahinter an). */
  channelAnchorId?: string;
  /** Position im Kanal-Lauf (vom Client zurückgeschickt). */
  channelCursor?: number;
};

/**
 * Eine Seite eines personalisierten Feeds bauen. Zwei Durchgänge:
 *   Pass 1 — nur Kandidaten, die in dieser Sitzung noch nicht dran waren UND
 *            nicht gerade eben (6 h) ausgeliefert bzw. (Shorts, 12 h) geschaut
 *            wurden. Auf einer gut gefüllten Instanz reicht das immer.
 *   Pass 2 — dieselbe Query ohne die harten Kurzzeitsperren und ohne das
 *            365-Tage-Fenster; das kürzlich Gezeigte konkurriert dann nur noch
 *            mit einem Malus mit. Läuft nur, wenn Pass 1 die Seite nicht füllt,
 *            damit eine Seite nie schrumpft und der Feed nie leer wirkt.
 * Shorts zusätzlich: ist auch danach nichts mehr übrig, wird die Sitzung
 * rotiert statt den Feed zu beenden.
 */
async function rankedFeed(opts: RankedFeedOptions): Promise<RankedPage> {
  const { userId, kind, surface, limit, page } = opts;
  const now = Date.now();
  const weights = WEIGHTS[surface];
  const viewer: Viewer = { id: userId, role: 'user' };

  // Bestandsnutzer bekommen ihr Profil beim ersten Feed-Aufruf aus Altdaten.
  await ensureInterestSeed(userId).catch(() => {});
  if (page <= 1) await pruneImpressions(userId, now).catch(() => {});

  // Sitzung: die mitgeschickte, sonst die zuletzt laufende fortsetzen, erst dann
  // eine frische. Ohne das Fortsetzen lieferte ein Neuladen nach einer Rotation
  // dieselbe Seite noch einmal (siehe `resumeFeedSession`).
  const entrySession = opts.session
    ? feedSessionId(surface, opts.session, now)
    : ((await resumeFeedSession(userId, surface, kind, now)) ??
      feedSessionId(surface, undefined, now));

  const hidden = mergeSensitiveTypes(
    await hiddenSensitiveTypesByUserId(userId),
    opts.discovery ? await discoveryHiddenTypes() : [],
  );
  const userHidden = await hiddenFeedFiltersByUserId(userId);
  const blocked = await blockedChannelIds(userId);

  let categoryId: string | null = null;
  if (opts.category) {
    const cat = await findCategoryBySlug(opts.category);
    if (!cat) return { items: [], nextCursor: null, session: entrySession, channelCursor: null };
    categoryId = cat.id;
  }

  const interest = interestScoreSql(userId, now);
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  const [f2d, f7d, f30d] = weights.freshness;
  const freshness = sql<number>`(case
      when ${sortKey} > ${now - 2 * 86_400_000} then ${f2d}
      when ${sortKey} > ${now - 7 * 86_400_000} then ${f7d}
      when ${sortKey} > ${now - 30 * 86_400_000} then ${f30d}
      else 0 end)`;
  // Beliebtheit trägt den Feed, solange das Profil leer ist (Kaltstart).
  const popularity = sql<number>`(case
      when ${videos.views} >= 1000 then 300
      when ${videos.views} >= 100 then 200
      when ${videos.views} >= 10 then 100
      else 0 end)`;
  const rank = sql<number>`(${interest} + ${freshness} + ${popularity}
      - ${impressionPenaltySql(userId, now)}
      - ${watchedPenaltySql(userId, now)}
      - ${reactedPenaltySql(userId)})`;
  // Rang-Fenster: alles innerhalb von `bucket` Milli-Punkten gilt als
  // gleichwertig. Erst danach entscheidet die Rotation (am längsten nicht
  // gesehen zuerst) und zuletzt der Zufall. Ohne dieses Fenster würde der
  // Zufall die Relevanz kippen, ohne Zufall wäre der Feed jeden Tag gleich.
  const rankBucket = sql<number>`(${rank} / ${weights.bucket})`;
  const lastTouched = lastTouchedSql(userId);

  // Den Einstieg gibt hier immer etwas anderes vor als der Feed-Index:
  // Kandidaten- bzw. Replay-Liste oder der Kanal des Kanal-Laufs
  const baseConditions = (entry: EntryPoint = 'list'): SQL[] => {
    const conds: SQL[] = [
      ...baseFeedConditions(now, {
        type: kind === 'short' ? 'short' : 'video',
        hidden,
        blockedIds: blocked,
        viewer,
        entry,
      }),
      ...userHiddenExclusion(userHidden.categoryIds, userHidden.tagNames),
    ];
    // Die Kategorie ebenso nur als Filter: Ihr Index sah dem Planer selektiver
    // aus als die Kandidatenliste (häufige Kategorie, 100 000 Videos: 33 statt 15 ms)
    if (categoryId) conds.push(filterEq(videos.categoryId, categoryId));
    if (kind === 'video') {
      // Fertig Geschautes bleibt draußen (wie „Weiterschauen").
      conds.push(
        sql`not exists (select 1 from watch_history whc
            where whc.video_id = ${videos.id} and whc.user_id = ${userId} and whc.completed = 1)`,
      );
    }
    return conds;
  };

  // Wiederholte Anfrage derselben Seite (Retry nach Netzfehler): exakt dieselbe
  // Antwort liefern, statt die Items der Sitzung stillschweigend zu verbrennen.
  // Die Sichtbarkeitsbedingungen gelten dabei erneut — ein zwischenzeitlich auf
  // privat gestelltes Video darf auch im Replay nicht mehr auftauchen.
  const replay = page > 1 ? await servedPageIds(userId, entrySession, page) : [];
  if (replay.length > 0) {
    const rows = await db
      .select({ video: videos, channel: channels })
      .from(videos)
      .innerJoin(channels, eq(videos.channelId, channels.id))
      .where(and(inArray(videos.id, replay), ...baseConditions()))
      .all();
    const byId = new Map(rows.map((r) => [r.video.id, r]));
    const ordered = replay.map((id) => byId.get(id)).filter((r) => r !== undefined);
    // Der Kanal-Lauf muss den Replay überstehen: Der Client schickt seine
    // Position erst nach einer erfolgreichen Antwort weiter, die wiederholte
    // Seite trägt also denselben Stand. Eine volle Seite aus dem Kanal heißt
    // „geht weiter", eine angebrochene „Kanal durch".
    const replayedFromChannel = opts.channelId
      ? ordered.filter((r) => r.video.channelId === opts.channelId).length
      : 0;
    return {
      items: await toPublicVideos(ordered),
      nextCursor: nextPageCursor(surface, ordered.length, limit, page),
      session: entrySession,
      channelCursor:
        replayedFromChannel >= limit ? (opts.channelCursor ?? 0) + replayedFromChannel : null,
    };
  }

  // Etwas mehr holen als gebraucht: Diversität + Entdeckungsquote sortieren
  // innerhalb der Seite um und brauchen dafür Reserve.
  const take = limit * 2 + 8;
  // Höchstzahl je Kanal auf einer Seite — gilt schon für die Kandidatenmenge.
  const maxPerChannel = Math.max(2, Math.ceil(limit / 4));

  const fetchRanked = async (conditions: SQL[], count: number): Promise<Candidate[]> => {
    const rows = await db
      .select({
        video: videos,
        channel: channels,
        interest,
        bucket: rankBucket,
        touched: lastTouched,
      })
      .from(videos)
      .innerJoin(channels, eq(videos.channelId, channels.id))
      .where(and(...conditions))
      .orderBy(desc(rankBucket), asc(lastTouched), sqlRandom(), desc(sortKey), desc(videos.id))
      .limit(count)
      .all();
    return rows.map((r) => ({
      video: r.video,
      channel: r.channel,
      interest: Number(r.interest),
      bucket: Number(r.bucket),
      touched: Number(r.touched),
    }));
  };

  /**
   * Ein Ranking-Durchgang — mit Kanal-Vielfalt schon in der KANDIDATENMENGE.
   *
   * Warum das sein muss: Steht ein Kanal stark im Profil, sortiert die Query
   * seine Shorts geschlossen nach vorne. Und wenn die Videos der Instanz weder
   * Kategorie noch Tags tragen, ist der Kanal sogar das EINZIGE Signal, das das
   * Profil überhaupt kennt — dann belegt ein einziger Kanal alle `take` Plätze.
   * Eine Umsortierung hinterher rettet das nicht: Sie kann nur verteilen, was in
   * der Menge steckt. Deshalb wird nachgeladen, sobald einzelne Kanäle die halbe
   * Kandidatenmenge belegen — dieselbe Rangfolge, nur ohne diese Kanäle.
   */
  const runPass = async (conditions: SQL[]): Promise<Candidate[]> => {
    const pool = await fetchRanked(conditions, take);
    const perChannel = new Map<string, number>();
    for (const c of pool) perChannel.set(c.channel.id, (perChannel.get(c.channel.id) ?? 0) + 1);
    const dominant = [...perChannel]
      .filter(([, n]) => n > maxPerChannel)
      .map(([id]) => id)
      .slice(0, MAX_FEED_CHANNELS);
    const dominantCount = dominant.reduce((n, id) => n + (perChannel.get(id) ?? 0), 0);
    if (dominant.length === 0 || dominantCount * 2 <= pool.length) return pool;
    const extra = await fetchRanked([...conditions, notInArray(videos.channelId, dominant)], take);
    const known = new Set(pool.map((c) => c.video.id));
    const merged = [...pool, ...extra.filter((c) => !known.has(c.video.id))];
    // Beide Teilmengen wieder in EINE Rangfolge bringen: gleiches Rang-Fenster →
    // am längsten nicht Gesehenes zuerst. Innerhalb dessen bleibt die Reihenfolge
    // der Query (inklusive Zufall) erhalten — der Sort ist stabil über den Index.
    return merged
      .map((c, index) => ({ c, index }))
      .sort((a, b) => b.c.bucket - a.c.bucket || a.c.touched - b.c.touched || a.index - b.index)
      .map((x) => x.c);
  };

  let sessionId = entrySession;
  // Was in dieser Sitzung schon ausgeliefert wurde, kommt nicht noch einmal —
  // und zwar auch beim erneuten EINSTIEG (Seite 1), nicht nur beim Blättern.
  // Sonst bekäme man beim zweiten Klick auf „Shorts" wieder die Spitze der
  // Liste. Dass der Feed dadurch nie leer läuft, garantiert Pass 3.
  const sessionExclusion = [sessionExclusionSql(userId, sessionId, now)];

  // Kanal-Einstieg: den Kanal von vorn bis hinten durchspielen (siehe
  // `channelRunPage`) — feste Reihenfolge der Kanalseite, kein Ranking, keine
  // Sitzungs- und keine Cooldown-Sperren. Weder Rang noch Gedächtnis dürfen
  // hier mitreden: Beides hat einen gezielten Kanal-Einstieg früher nach ein
  // paar Shorts in den globalen Feed kippen lassen.
  //
  // Keine Umsortierung durch arrangeFeedPage: Kanal-Vielfalt und
  // Entdeckungsquote wären hier gerade das Gegenteil dessen, was der Nutzer
  // möchte.
  const channelRun = opts.channelId
    ? await channelRunPage({
        channelId: opts.channelId,
        sort: opts.channelSort ?? 'newest',
        anchorId: opts.channelAnchorId,
        // Ohne mitgeschickte Position aus der Seitennummer ableiten: Ältere
        // Clients (App-Builds) kennen `channelCursor` nicht und bekämen sonst
        // auf JEDER Seite wieder den Anfang des Kanals.
        cursor: opts.channelCursor ?? (page - 1) * limit,
        limit,
        // Einstieg über Kanal + Art — ein Kanal mit Tausenden Videos und
        // wenigen Shorts wird so nicht ganz gelesen, um die Shorts zu zählen
        conditions: baseConditions('channels'),
      })
    : null;
  const fromChannel: Candidate[] = (channelRun?.rows ?? []).map((r) => ({
    video: r.video,
    channel: r.channel,
    interest: 0,
    bucket: 0,
    touched: 0,
  }));

  // Ist der Kanal durch (oder gar keiner gesetzt), geht es normal weiter.
  const rest = limit - fromChannel.length;
  let filler: Candidate[] = [];
  if (rest > 0) {
    // Gerankt wird nur über eine begrenzte Kandidatenmenge (feedCandidates.ts:
    // neueste, beliebteste, Profil, Entdeckung) — vorher über JEDES öffentliche
    // Video, und die Dauer wuchs mit dem Katalog (100 000 Videos: ~1 s, so
    // lange stand bei libsql der ganze Server). Der Kanal-Lauf oben bleibt unbegrenzt.
    const pool = inArray(videos.id, await feedCandidateIds({ kind, now, userId, categoryId }));
    // Pass 1: strenge Sperren + Kandidatenfenster
    let candidates = await runPass([
      ...baseConditions(),
      pool,
      ...sessionExclusion,
      hardCooldownExclusionSql(userId, now),
      ...(kind === 'short' ? [recentlyWatchedExclusionSql(userId, now)] : []),
      gt(sortKey, now - CANDIDATE_WINDOW_MS),
    ]);

    // Pass 2: Die Wiedervorlage-Pausen und das Zeitfenster fallen weg, der Malus
    // im Rang bleibt. Der komplette Kandidatenraum wird NEU gerankt (statt nur
    // hinten angehängt) — sonst stünden auf kleinen Instanzen drei frische Items
    // vor allem, was wirklich zum Profil passt.
    if (candidates.length < rest) {
      candidates = await runPass([...baseConditions(), pool, ...sessionExclusion]);
    }

    // Pass 3: Die Sitzung ist erschöpft — alles Verfügbare war schon dran.
    // Jetzt wird die Sitzung rotiert und AUFGEFÜLLT statt den Feed zu beenden.
    // Wiederholungen sind an dieser Stelle ausdrücklich in Ordnung; die
    // Sortierung nach `lastSeen` liefert das am längsten nicht Gesehene zuerst.
    //
    // Der Swipe-Feed rotiert auf JEDER Seite — er endet nie. Die Startseite nur
    // beim EINSTIEG (Seite 1):
    //
    //  * Seite 1 muss rotieren dürfen. Die Sitzungs-Exklusion gilt auch beim
    //    Wiedereinstieg; ohne Rotation bekäme man beim zweiten Öffnen der
    //    Startseite innerhalb desselben Zeitfensters einen LEEREN Feed.
    //  * Ab Seite 2 (Infinite Scroll) darf sie NICHT mehr rotieren. Eine
    //    Grid-Liste kann dasselbe Video nicht zweimal zeigen, der Client filtert
    //    die Wiederholungen also komplett weg — die Liste wächst nicht, der
    //    Sentinel bleibt im Bild, der IntersectionObserver löst sofort das
    //    nächste Nachladen aus. Ergebnis: eine Endlosschleife aus Requests, in
    //    der nur die Skeleton-Karten flackern und die Liste springt. Hier ist
    //    eine knappe letzte Seite genau richtig: Sie beendet den Scroll.
    //    (Der Abo-Feed paginiert über Zeitstempel und war nie betroffen.)
    const darfRotieren = surface === 'shorts' || page <= 1;
    if (darfRotieren && candidates.length < rest) {
      sessionId = rotatedSessionId(surface, now);
      const known = new Set(candidates.map((c) => c.video.id));
      const refill = await runPass([...baseConditions(), pool]);
      candidates = [...candidates, ...refill.filter((c) => !known.has(c.video.id))];
    }

    const alreadyPicked = new Set(fromChannel.map((c) => c.video.id));
    filler = arrangeFeedPage(
      candidates.filter((c) => !alreadyPicked.has(c.video.id)),
      rest,
      weights,
      // Der Kanal-Vorrang steht direkt davor: Die Abstandsregel muss über diese
      // Naht hinweg gelten, sonst hängen an den Kanal-Block nahtlos weitere
      // Shorts desselben Kanals an.
      { maxPerChannel, precedingChannelIds: fromChannel.slice(-2).map((c) => c.channel.id) },
    );
  }

  const chosen = [...fromChannel, ...filler];

  // Föderierte Shorts beimischen — NUR im Swipe-Feed.
  //
  // Auf der Startseite wäre das eine Dopplung: Sie zeigt fremde Inhalte bereits
  // in eigenen Reihen (`/videos/home-remote` bzw. der Abo-Feed). Der Swipe-Feed
  // ist die einzige Fläche, auf der Föderiertes bisher überhaupt nicht vorkam —
  // dort war es allein über einen Deep-Link erreichbar.
  //
  // Ein Kanal-Einstieg (`?channel=`) bleibt ebenfalls unberührt: Wer gezielt
  // einen Kanal öffnet, will dessen Videos sehen und nichts dazwischen.
  let entries: FeedEntry[] = chosen.map((c) => ({ kind: 'local' as const, c }));
  if (
    surface === 'shorts' &&
    kind === 'short' &&
    !opts.channelId &&
    (await getSettings()).remoteShortsInFeed
  ) {
    const remote = await fetchRemoteShortCandidates({
      userId,
      sessionId,
      now,
      weights,
      hideSensitive: hidden.includes('other'),
      limit: Math.max(4, Math.ceil(limit * REMOTE_FEED_SHARE) + 4),
      page,
    }).catch(() => [] as RemoteCandidate[]);
    if (remote.length > 0) entries = weaveRemote(chosen, remote, limit);
  }

  await recordImpressions(
    userId,
    entries.map((e) => e.c.video.id),
    { surface, sessionId, page, now },
  );
  // Lokale Einträge gebündelt serialisieren, dann in der Feed-Reihenfolge einsetzen
  const locals = await toPublicVideos(entries.flatMap((e) => (e.kind === 'local' ? [e.c] : [])));
  let nextLocal = 0;
  return {
    items: entries.map((e) =>
      e.kind === 'local' ? locals[nextLocal++]! : remoteVideoToPublic(e.c.video, e.c.actor),
    ),
    nextCursor: nextPageCursor(surface, entries.length, limit, page),
    session: sessionId,
    channelCursor: channelRun?.nextCursor ?? null,
  };
}

/**
 * Gibt es eine nächste Seite?
 *
 * Für den immersiven Swipe-Feed lautet die Antwort: **immer**, solange die
 * Instanz überhaupt einen sichtbaren Short hat. Ein Swipe-Feed hat kein Ende —
 * sind alle Shorts durch, rotiert Pass 3 die Sitzung und liefert sie erneut,
 * am längsten nicht Gesehenes zuerst. Vorher hing das an `>= limit`: Eine
 * Instanz mit weniger Shorts als einer Seitenlänge endete nach genau einer
 * Seite, und auch sonst genügte eine einzige knappe Seite (Sichtbarkeit
 * geändert, Cooldowns), um den Feed endgültig abzuschneiden.
 *
 * Die Startseite behält das alte Verhalten — dort ist ein Ende richtig.
 */
function nextPageCursor(
  surface: FeedSurface,
  count: number,
  limit: number,
  page: number,
): number | null {
  if (count === 0) return null;
  return surface === 'shorts' || count >= limit ? page + 1 : null;
}

/**
 * Seite zusammenstellen: Kanal-Vielfalt erzwingen und einen festen Anteil für
 * Entdeckungen reservieren. Ohne das kippt ein starkes Profil den Feed in eine
 * Monokultur — und ohne neue Themen bekommt das Profil auch keine neuen Signale.
 *
 * Gewählt wird immer der bestplatzierte Kandidat, der noch passt: erst mit
 * beiden Regeln (Anteil je Kanal + Abstand), dann nur mit dem Abstand, zuletzt
 * ohne. Vorher wurde die Seite ab dem ersten Engpass in einem Rutsch
 * „aufgefüllt" — und dieser Rest ignorierte beide Regeln komplett. Genau dort
 * entstand der Eindruck, der Feed schlage fast nur einen Kanal vor: Sobald die
 * Kandidatenmenge dünn wurde (kleine Instanz, viel im Cooldown, Pass-3-Refill),
 * war der halbe Rest der Seite ein einziger Kanal am Stück.
 */
/**
 * Ein föderiertes Video in die Form bringen, die Feeds und Listen ausliefern.
 *
 * Der Swipe-Feed und „Weitere Videos" arbeiten mit `PublicVideo` samt
 * `remote`-Flag — der Client kennt fremde Einträge daran und verlinkt sie auf
 * /remote/:id bzw. schaltet Reaktionen, Kommentare, Melden und Blockieren um.
 * Deshalb wird hier dieselbe Form gebaut, statt dem Client einen zweiten
 * Item-Typ zuzumuten.
 *
 * `resolveRemoteHls` entscheidet dabei wie überall, ob direkt auf die fremde
 * Instanz gezeigt wird oder über den eigenen Medien-Proxy (CORS-Befund je Host).
 */
export function remoteVideoToPublic(video: DbRemoteVideo, actor: DbRemoteActor): PublicVideo {
  const hls = resolveRemoteHls(video.hlsUrl);
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    visibility: 'public',
    status: 'ready',
    isShort: video.isShort,
    shortPreference: 'auto',
    sensitiveType: video.sensitive ? 'other' : null,
    durationSeconds: video.durationSeconds,
    thumbnailUrl: video.thumbnailUrl,
    // Kein animiertes Vorschaubild: das erzeugt der eigene Runner, fremde
    // Instanzen liefern nichts Vergleichbares mit.
    previewUrl: null,
    hlsUrl: hls.url,
    hlsFallbackUrl: hls.fallbackUrl,
    views: video.views,
    likes: video.likesCount,
    dislikes: video.dislikesCount,
    commentsCount: video.commentsCount,
    createdAt: video.publishedAt ?? video.createdAt,
    publishedAt: video.publishedAt,
    tags: [],
    category: null,
    downloadEnabled: false,
    downloadable: false,
    hasChatReplay: false,
    remote: true,
    channel: {
      id: actor.id,
      handle: actor.handle,
      name: actor.name || actor.handle,
      avatarUrl: actor.avatarUrl,
      live: false,
      // Föderierte Inhalte sind per Definition öffentlich — sie kamen über AP.
      audience: 'public',
    },
    collaborators: [],
  };
}

/**
 * Föderierte Kandidaten für den Swipe-Feed — gerankt, nicht chronologisch.
 *
 * Die Terme entsprechen so weit wie möglich denen lokaler Videos, damit beide
 * Seiten vergleichbar bleiben: Actor-Interesse (gedeckelt wie der Kanal-Term),
 * Frische in denselben Stufen, Beliebtheit nach denselben Schwellen, minus
 * Impressions- und Reaktions-Malus. Kein Verlaufs-Malus — `watch_history`
 * verweist per Fremdschlüssel auf `videos` und kennt föderierte Einträge nicht.
 *
 * Ausgeschlossen wird, was auch sonst nicht auftauchen darf: vom Nutzer
 * blockierte Actors, als sensibel markierte Videos je nach Richtlinie, alles
 * ohne abspielbare Quelle — und was in dieser Feed-Sitzung schon dran war.
 */
async function fetchRemoteShortCandidates(opts: {
  userId: string;
  sessionId: string;
  now: number;
  weights: RankWeights;
  hideSensitive: boolean;
  limit: number;
  page: number;
}): Promise<RemoteCandidate[]> {
  const { userId, sessionId, now, weights, hideSensitive, limit, page } = opts;
  const [f2d, f7d, f30d] = weights.freshness;
  const sortKey = sql<number>`coalesce(${remoteVideos.publishedAt}, ${remoteVideos.createdAt})`;
  const freshness = sql<number>`(case
      when ${sortKey} > ${now - 2 * 86_400_000} then ${f2d}
      when ${sortKey} > ${now - 7 * 86_400_000} then ${f7d}
      when ${sortKey} > ${now - 30 * 86_400_000} then ${f30d}
      else 0 end)`;
  const popularity = sql<number>`(case
      when ${remoteVideos.views} >= 1000 then 300
      when ${remoteVideos.views} >= 100 then 200
      when ${remoteVideos.views} >= 10 then 100
      else 0 end)`;
  // Malus aus dem Feed-Gedächtnis: `feed_impressions.item_id` ist bewusst
  // generisch (keine Fremdschlüssel-Bindung an `videos`), föderierte Einträge
  // liegen also in derselben Tabelle wie lokale.
  const impression = sql<number>`coalesce((select
      (case when fi.last_seen_at is null then 0
            when ${now} - fi.last_seen_at < ${6 * 3_600_000} then 1500
            when ${now} - fi.last_seen_at < ${24 * 3_600_000} then 800
            when ${now} - fi.last_seen_at < ${3 * 86_400_000} then 400
            when ${now} - fi.last_seen_at < ${7 * 86_400_000} then 150
            else 0 end)
      + (case when fi.seen_count > 5 then 5 else fi.seen_count end) * 150
    from feed_impressions fi
     where fi.user_id = ${userId} and fi.item_id = ${remoteVideos.id}), 0)`;
  const reacted = sql<number>`(case when exists (select 1 from remote_video_reactions rvr
      where rvr.user_id = ${userId} and rvr.remote_video_id = ${remoteVideos.id}) then 800 else 0 end)`;
  const lastSeen = sql<number>`coalesce((select fi.last_seen_at from feed_impressions fi
      where fi.user_id = ${userId} and fi.item_id = ${remoteVideos.id}), 0)`;
  const rank = sql<number>`(${remoteInterestScoreSql(userId, now)} + ${freshness} + ${popularity}
      - ${impression} - ${reacted})`;
  const bucket = sql<number>`(${rank} / ${weights.bucket})`;

  const rows = await db
    .select({ video: remoteVideos, actor: remoteActors, bucket, touched: lastSeen })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(
      and(
        eq(remoteVideos.isShort, true),
        isNotNull(remoteVideos.hlsUrl),
        ...(hideSensitive ? [eq(remoteVideos.sensitive, false)] : []),
        // In dieser Sitzung schon ausgeliefert → nicht noch einmal.
        sql`not exists (select 1 from feed_impressions fi
              where fi.user_id = ${userId} and fi.item_id = ${remoteVideos.id}
                and fi.session_id = ${sessionId})`,
        // Ab Seite 2 ein zweiter Riegel: Erschöpfen sich die lokalen
        // Kandidaten, rotiert Pass 3 die Sitzung. Unter der frischen Sitzungs-ID
        // ist oben aber nichts gebucht, und die eben erst ausgelieferten fremden
        // Shorts kämen sofort wieder — beim Weiterwischen also endlos dieselben.
        // Es gibt naturgemäß viel weniger föderierte als lokale Shorts, deshalb
        // fällt das hier noch schneller auf.
        ...(page > 1
          ? [
              sql`not exists (select 1 from feed_impressions fi
                    where fi.user_id = ${userId} and fi.item_id = ${remoteVideos.id}
                      and fi.last_served_at > ${now - 2 * 60 * 60_000})`,
            ]
          : []),
        // Vom Nutzer blockierte fremde Kanäle
        sql`not exists (select 1 from channel_blocks cb
              where cb.user_id = ${userId} and cb.remote_actor_id = ${remoteVideos.remoteActorId})`,
      ),
    )
    .orderBy(desc(bucket), asc(lastSeen), sqlRandom(), desc(sortKey))
    .limit(limit)
    .all();

  return rows.map((r) => ({
    video: r.video,
    actor: r.actor,
    bucket: Number(r.bucket),
    touched: Number(r.touched),
  }));
}

/**
 * Föderierte Einträge zwischen die lokalen mischen.
 *
 * Gleichmäßig verteilt statt am Stück: Ein Block fremder Videos mitten im Feed
 * fühlt sich wie ein Werbeblock an. Zwei Einträge desselben fremden Actors
 * landen nie direkt hintereinander — dieselbe Regel, die `arrangeFeedPage` für
 * lokale Kanäle durchsetzt.
 */
function weaveRemote(local: Candidate[], remote: RemoteCandidate[], limit: number): FeedEntry[] {
  const take = Math.min(remote.length, Math.floor(limit * REMOTE_FEED_SHARE));
  if (take === 0) return local.map((c) => ({ kind: 'local' as const, c }));

  const out: FeedEntry[] = [];
  const locals = local.slice();
  const remotes = remote.slice(0, take);
  // Abstand so wählen, dass die fremden Einträge über die ganze Seite reichen.
  const step = Math.max(2, Math.floor((locals.length + remotes.length) / (remotes.length + 1)));
  let lastRemoteActor = '';
  let nextAt = step;

  while (out.length < limit && (locals.length > 0 || remotes.length > 0)) {
    const wantRemote = out.length >= nextAt && remotes.length > 0;
    if (wantRemote) {
      // Nicht zweimal derselbe fremde Actor in Folge — sonst nachrücken lassen.
      const index = remotes.findIndex((r) => r.actor.id !== lastRemoteActor);
      const pick = index >= 0 ? index : 0;
      const [r] = remotes.splice(pick, 1);
      if (r) {
        out.push({ kind: 'remote', c: r });
        lastRemoteActor = r.actor.id;
        nextAt = out.length + step;
        continue;
      }
    }
    const l = locals.shift();
    if (l) {
      out.push({ kind: 'local', c: l });
      continue;
    }
    // Lokale sind alle — Rest mit den verbliebenen fremden auffüllen.
    const r = remotes.shift();
    if (!r) break;
    out.push({ kind: 'remote', c: r });
    lastRemoteActor = r.actor.id;
  }
  return out;
}

function arrangeFeedPage(
  candidates: Candidate[],
  limit: number,
  weights: RankWeights,
  opts: { maxPerChannel?: number; precedingChannelIds?: string[] } = {},
): Candidate[] {
  const picked: Candidate[] = [];
  const perChannel = new Map<string, number>();
  const maxPerChannel = opts.maxPerChannel ?? Math.max(2, Math.ceil(limit / 4));
  // Kanäle unmittelbar VOR dieser Teilseite (Kanal-Vorrang) — die Abstandsregel
  // gilt über die Naht hinweg.
  const trail: string[] = [...(opts.precedingChannelIds ?? [])];

  const inARow = (channelId: string): number => {
    let n = 0;
    for (let i = trail.length - 1; i >= 0 && trail[i] === channelId; i--) n++;
    return n;
  };
  const place = (c: Candidate): void => {
    picked.push(c);
    trail.push(c.channel.id);
    perChannel.set(c.channel.id, (perChannel.get(c.channel.id) ?? 0) + 1);
  };

  const rest = candidates.slice();
  while (picked.length < limit && rest.length > 0) {
    let index = rest.findIndex(
      (c) =>
        (perChannel.get(c.channel.id) ?? 0) < maxPerChannel &&
        inARow(c.channel.id) < weights.maxSameChannelInARow,
    );
    // Anteil erschöpft, aber der Abstand lässt sich noch halten
    if (index < 0) {
      index = rest.findIndex((c) => inARow(c.channel.id) < weights.maxSameChannelInARow);
    }
    // Nur noch ein Kanal übrig: eine volle Seite ist wichtiger als Vielfalt
    if (index < 0) index = 0;
    const [next] = rest.splice(index, 1);
    if (next) place(next);
  }

  // Entdeckungsquote: mindestens X % der Seite ohne Profiltreffer. Fehlt etwas,
  // werden die schwächsten Profiltreffer gegen die besten Unbekannten getauscht.
  const wanted = Math.floor((picked.length * weights.explorePercent) / 100);
  let have = picked.filter((c) => c.interest <= 0).length;
  const pool = rest.filter((c) => c.interest <= 0);
  while (have < wanted && pool.length > 0) {
    // schwächsten Profiltreffer von hinten ersetzen
    let worst = -1;
    for (let j = picked.length - 1; j >= 0; j--) {
      if ((picked[j]?.interest ?? 0) > 0) {
        worst = j;
        break;
      }
    }
    if (worst < 0) break;
    // Der Tausch darf die Abstandsregel nicht durch die Hintertür brechen.
    const okAt = (position: number, c: Candidate): boolean =>
      picked[position - 1]?.channel.id !== c.channel.id &&
      picked[position + 1]?.channel.id !== c.channel.id;
    const at = pool.findIndex((c) => okAt(worst, c));
    const [replacement] = pool.splice(at < 0 ? 0 : at, 1);
    if (!replacement) break;
    picked[worst] = replacement;
    have++;
  }
  return picked;
}

// Personalisierter Shorts-Feed („Story"): identische Maschine, andere Gewichte.
export async function listPersonalizedShortsFeed(
  userId: string,
  opts: {
    cursor?: number;
    limit?: number;
    session?: string;
    page?: number;
    /** true = Discovery-Fläche (z. B. Shorts-Reihe der Startseite) → Instanz-
     *  Regel „sexuell/gewalttätig ausblenden" greift zusätzlich. Der immersive
     *  Swipe-Feed ruft mit false — dort zeigt der Warnschirm die Inhalte normal. */
    discovery?: boolean;
    /** Einstieg über eine Kanalseite: dessen Shorts vollständig durchspielen. */
    channelId?: string;
    channelSort?: ChannelFeedSort;
    channelAnchorId?: string;
    channelCursor?: number;
  } = {},
): Promise<RankedPage> {
  const surface: FeedSurface = opts.discovery ? 'home' : 'shorts';
  return rankedFeed({
    userId,
    kind: 'short',
    surface,
    discovery: opts.discovery ?? false,
    page: opts.page ?? opts.cursor ?? 1,
    limit: Math.min(opts.limit ?? 24, 50),
    session: opts.session,
    channelId: opts.channelId,
    channelSort: opts.channelSort,
    channelAnchorId: opts.channelAnchorId,
    channelCursor: opts.channelCursor,
  });
}

/**
 * Shorts-Swipe-Feed für GÄSTE. Ohne Konto gibt es kein Profil und kein
 * serverseitiges Gedächtnis — der Feed war deshalb strikt chronologisch und
 * lieferte bei jedem Einstieg exakt dieselben Shorts in derselben Reihenfolge.
 * Für einen Swipe-Feed ist das unbrauchbar.
 *
 * Ersatz: Der Client führt sein Gedächtnis selbst (localStorage) und schickt
 * die zuletzt gesehenen IDs als `excludeIds`. Sortiert wird nach Frische-Fenster
 * und danach zufällig — jeder Einstieg sieht also anders aus. Ist alles
 * ausgeschlossen, wird ohne Ausschlussliste aufgefüllt: lieber eine
 * Wiederholung als ein leerer Feed.
 */
export async function listGuestShortsFeed(
  opts: {
    channelId?: string;
    channelSort?: ChannelFeedSort;
    channelAnchorId?: string;
    channelCursor?: number;
    excludeIds?: string[];
    limit?: number;
    page?: number;
    hidden?: SensitiveType[];
    viewer?: Viewer;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null; channelCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const page = Math.max(1, opts.page ?? 1);
  const now = Date.now();
  const exclude = (opts.excludeIds ?? []).slice(0, 300);
  const sortKey = sql<number>`coalesce(${videos.publishedAt}, ${videos.createdAt})`;
  const freshness = sql<number>`(case
      when ${sortKey} > ${now - 2 * 86_400_000} then 2
      when ${sortKey} > ${now - 30 * 86_400_000} then 1
      else 0 end)`;

  // Zufall über eine begrenzte Kandidatenmenge statt über alle Shorts (wie das
  // Ranking, feedCandidates.ts) — lazy, der Kanal-Lauf allein braucht sie nicht
  let pool: SQL | null = null;
  const run = async (withExclude: boolean): Promise<Candidate[]> => {
    pool ??= inArray(videos.id, await feedCandidateIds({ kind: 'short', now }));
    const conds: SQL[] = [
      ...baseFeedConditions(now, {
        type: 'short',
        hidden: opts.hidden,
        viewer: opts.viewer,
        entry: 'list',
      }),
      pool,
    ];
    if (withExclude && exclude.length > 0) conds.push(notInArray(videos.id, exclude));
    const rows = await db
      .select({ video: videos, channel: channels })
      .from(videos)
      .innerJoin(channels, eq(videos.channelId, channels.id))
      .where(and(...conds))
      .orderBy(desc(freshness), sqlRandom(), desc(videos.id))
      .limit(limit)
      .all();
    return rows.map((r) => ({
      video: r.video,
      channel: r.channel,
      interest: 0,
      bucket: 0,
      touched: 0,
    }));
  };

  const picked: Candidate[] = [];
  const seen = new Set<string>();
  const add = (list: Candidate[]) => {
    for (const c of list) {
      if (picked.length >= limit || seen.has(c.video.id)) continue;
      seen.add(c.video.id);
      picked.push(c);
    }
  };

  // Kanal-Einstieg: exakt derselbe Lauf wie für Angemeldete — der ganze Kanal in
  // der Reihenfolge der Kanalseite, danach erst der Zufallsfeed. Die
  // Ausschlussliste des Clients gilt hier NICHT: Sie soll Wiedergänger im
  // globalen Feed verhindern, nicht Lücken in einen gezielt geöffneten Kanal
  // reißen.
  const channelRun = opts.channelId
    ? await channelRunPage({
        channelId: opts.channelId,
        sort: opts.channelSort ?? 'newest',
        anchorId: opts.channelAnchorId,
        // Ohne mitgeschickte Position: aus der Seitennummer ableiten (s. o.).
        cursor: opts.channelCursor ?? (page - 1) * limit,
        limit,
        // Einstieg über Kanal + Art (wie im Ranking-Feed)
        conditions: baseFeedConditions(now, {
          type: 'short',
          hidden: opts.hidden,
          viewer: opts.viewer,
          entry: 'channels',
        }),
      })
    : null;
  if (channelRun) {
    add(
      channelRun.rows.map((r) => ({
        video: r.video,
        channel: r.channel,
        interest: 0,
        bucket: 0,
        touched: 0,
      })),
    );
  }
  if (picked.length < limit) add(await run(true));
  // Alles schon gesehen? Dann ohne Ausschlussliste auffüllen (Wiederholung ok).
  if (picked.length < limit) add(await run(false));

  return {
    items: await toPublicVideos(picked),
    // Auch ohne Konto endet der Swipe-Feed nie: Solange überhaupt ein Short
    // sichtbar ist, gibt es eine nächste Seite — der dritte Lauf oben füllt
    // notfalls ohne Ausschlussliste auf.
    nextCursor: picked.length > 0 ? page + 1 : null,
    channelCursor: channelRun?.nextCursor ?? null,
  };
}

// „Weitere Videos" auf der Watch-Seite: erst gleicher Kanal, dann global auffüllen.
export type RelatedFilter =
  'alle' | 'kanal' | 'aehnlich' | 'empfehlungen' | 'neu' | 'angesehen' | 'tag';

/** Wie viele Shorts die Reihe über „Weitere Videos" höchstens bekommt. */
const RELATED_SHORTS_LIMIT = 8;

/**
 * Wovon „Weitere Videos" ausgeht. Mehr als ID und Kanal braucht die Auswahl
 * nicht — ein föderiertes Video (listRemoteRelatedVideos) gibt als Kanal ''
 * an: Kein lokales Video gehört zu ihm, „gleicher Kanal" liefert dort nichts.
 */
type RelatedSeed = Pick<DbVideo, 'id' | 'channelId'>;

interface RelatedContext {
  video: RelatedSeed;
  now: number;
  filter: RelatedFilter;
  tag?: string;
  userId?: string;
  hidden: SensitiveType[];
  userHidden: { categoryIds: string[]; tagNames: string[] };
  blocked: string[];
  viewer: Viewer;
}

// Verwandte Videos für die Watch-Seite — mit YouTube-artigen Filtern.
//
// Die Watch-Seite verteilt das Ergebnis auf ZWEI Flächen: die Shorts-Reihe und
// die Liste „Weitere Videos". Eine einzige gemischte Abfrage füllt auf einer
// Instanz mit vielen Shorts nur die Reihe — Shorts sind die häufigeren und
// neueren Uploads und verdrängen die Videos komplett aus dem Limit, „Weitere
// Videos" bleibt leer. Deshalb läuft jeder Filter ZWEIMAL, je einmal pro Art.
export async function listRelatedVideos(
  videoId: string,
  opts: { filter?: RelatedFilter; limit?: number; userId?: string; tag?: string } = {},
): Promise<PublicVideo[]> {
  const limit = opts.limit ?? 12;
  const video = await findVideoById(videoId);
  if (!video) return [];
  const ctx = await relatedContext(video, opts);
  const [fullLength, shorts] = await Promise.all([
    relatedOfKind(ctx, false, limit),
    relatedOfKind(ctx, true, RELATED_SHORTS_LIMIT),
  ]);
  return [...fullLength, ...shorts];
}

async function relatedContext(
  video: RelatedSeed,
  opts: { filter?: RelatedFilter; userId?: string; tag?: string },
): Promise<RelatedContext> {
  return {
    video,
    now: Date.now(),
    filter: opts.filter ?? 'alle',
    tag: opts.tag,
    userId: opts.userId,
    // „Weitere Videos" ist eine Empfehlungs-Fläche → Discovery-Regel greift zusätzlich.
    hidden: mergeSensitiveTypes(
      await hiddenSensitiveTypesByUserId(opts.userId ?? null),
      await discoveryHiddenTypes(),
    ),
    // Empfehlungen respektieren auch die vom Nutzer ausgeblendeten Kategorien/Tags.
    userHidden: opts.userId
      ? await hiddenFeedFiltersByUserId(opts.userId)
      : { categoryIds: [], tagNames: [] },
    blocked: opts.userId ? await blockedChannelIds(opts.userId) : [],
    viewer: opts.userId ? { id: opts.userId, role: 'user' } : null,
  };
}

/**
 * „Weitere Videos" zu einem FÖDERIERTEN Video (Remote-Seite) — dieselben Filter
 * und dieselbe Aufteilung (Videos und Shorts getrennt) wie lokal:
 * - kanal: die anderen Videos desselben föderierten Kanals,
 * - alle: davon höchstens die Hälfte zuerst, dann föderiert und lokal gemischt
 *   nach Aktualität,
 * - neu: föderiert und lokal gemischt, neueste zuerst,
 * - empfehlungen / angesehen: wie lokal (Profil bzw. eigener Verlauf).
 * „Ähnlich" (Tag-Überschneidung) gibt es nicht — föderierte Videos bringen
 * keine Tags mit; der Filter fällt wie lokal ohne Tags auf „alle" zurück.
 */
export async function listRemoteRelatedVideos(
  remoteVideoId: string,
  opts: { filter?: RelatedFilter; limit?: number; userId?: string } = {},
): Promise<PublicVideo[]> {
  const limit = opts.limit ?? 12;
  const seed = await db
    .select({ id: remoteVideos.id, actorId: remoteVideos.remoteActorId })
    .from(remoteVideos)
    .where(eq(remoteVideos.id, remoteVideoId))
    .get();
  if (!seed) return [];
  const ctx = await relatedContext({ id: seed.id, channelId: '' }, opts);
  const remote = {
    excludeId: seed.id,
    // AP kennt keine Kategorien — sensible föderierte Videos zählen als „Sonstiges"
    hideSensitive: ctx.hidden.includes('other'),
    blockedActorIds: opts.userId ? await blockedRemoteActorIds(opts.userId) : [],
  };

  const ofKind = async (isShort: boolean, n: number): Promise<PublicVideo[]> => {
    if (ctx.filter === 'kanal') {
      return remoteRelatedOfKind({ ...remote, actorId: seed.actorId, isShort, limit: n });
    }
    if (ctx.filter === 'empfehlungen' || ctx.filter === 'angesehen') {
      return relatedOfKind(ctx, isShort, n);
    }
    if (ctx.filter === 'neu') {
      const [fromRemote, local] = await Promise.all([
        remoteRelatedOfKind({ ...remote, isShort, limit: n }),
        relatedOfKind(ctx, isShort, n),
      ]);
      return mergeNewest([fromRemote, local], n);
    }
    // alle (auch aehnlich/tag — dafür fehlen föderierten Videos die Tags)
    const [sameChannel, otherRemote, local] = await Promise.all([
      remoteRelatedOfKind({ ...remote, actorId: seed.actorId, isShort, limit: Math.ceil(n / 2) }),
      remoteRelatedOfKind({ ...remote, notActorId: seed.actorId, isShort, limit: n }),
      relatedOfKind({ ...ctx, filter: 'alle' }, isShort, n),
    ]);
    return [...sameChannel, ...mergeNewest([otherRemote, local], n)].slice(0, n);
  };
  const [fullLength, shorts] = await Promise.all([
    ofKind(false, limit),
    ofKind(true, RELATED_SHORTS_LIMIT),
  ]);
  return [...fullLength, ...shorts];
}

/** Föderierte Videos einer Art — nur mit abspielbarem Stream, neueste zuerst. */
async function remoteRelatedOfKind(opts: {
  isShort: boolean;
  limit: number;
  excludeId: string;
  actorId?: string;
  notActorId?: string;
  hideSensitive: boolean;
  blockedActorIds: string[];
}): Promise<PublicVideo[]> {
  const conditions: SQL[] = [
    eq(remoteVideos.isShort, opts.isShort),
    isNotNull(remoteVideos.hlsUrl),
    ne(remoteVideos.id, opts.excludeId),
  ];
  if (opts.actorId) conditions.push(eq(remoteVideos.remoteActorId, opts.actorId));
  if (opts.notActorId) conditions.push(ne(remoteVideos.remoteActorId, opts.notActorId));
  if (opts.hideSensitive) conditions.push(eq(remoteVideos.sensitive, false));
  if (opts.blockedActorIds.length > 0) {
    conditions.push(notInArray(remoteVideos.remoteActorId, opts.blockedActorIds));
  }
  const rows = await db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(and(...conditions))
    .orderBy(desc(remoteVideos.publishedAt))
    .limit(opts.limit)
    .all();
  return rows.map(({ video, actor }) => remoteVideoToPublic(video, actor));
}

/** Mehrere Listen zu einer mischen: neueste zuerst, jedes Video nur einmal. */
function mergeNewest(lists: PublicVideo[][], limit: number): PublicVideo[] {
  const seen = new Set<string>();
  return lists
    .flat()
    .filter((v) => (seen.has(v.id) ? false : (seen.add(v.id), true)))
    .sort((a, b) => (b.publishedAt ?? b.createdAt) - (a.publishedAt ?? a.createdAt))
    .slice(0, limit);
}

async function relatedOfKind(
  ctx: RelatedContext,
  isShort: boolean,
  limit: number,
): Promise<PublicVideo[]> {
  const { video, now, filter, hidden, userHidden, blocked, viewer } = ctx;
  const videoId = video.id;

  // Einstieg wie bei baseFeedConditions: Geben Kanal, Verlauf oder Tag den Weg
  // vor, sind die Feed-Bedingungen nur Filter — sonst lief der Planer über den
  // breiten Feed-Index den ganzen Katalog ab (100 000 Videos: Tag 80 ms,
  // Angesehen 72, Ähnlich 64, kleiner Kanal 29).
  const base = (entry: EntryPoint = 'feed') => {
    const is = entry === 'feed' ? eq : filterEq;
    const isKind = entry === 'list' ? filterEq : eq;
    return [
      ...sensitiveExclusion(hidden),
      ...userHiddenExclusion(userHidden.categoryIds, userHidden.tagNames),
      ...blockedChannelExclusion(blocked),
      is(videos.visibility, 'public'),
      is(videos.status, 'ready'),
      isKind(videos.isShort, isShort),
      or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
      isNull(channels.bannedAt),
      channelViewableSql(viewer),
      ne(videos.id, videoId),
    ];
  };
  const toPublic = (rows: Array<{ video: DbVideo; channel: DbChannel }>) => toPublicVideos(rows);

  // „Von diesem Kanal": nur Videos desselben Kanals
  if (filter === 'kanal') {
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base('channels'), eq(videos.channelId, video.channelId)))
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
    if (ctx.userId) {
      const feed = isShort
        ? await listPersonalizedShortsFeed(ctx.userId, { limit: limit + 1, discovery: true })
        : await listPersonalizedFeed(ctx.userId, { limit: limit + 1 });
      return feed.items.filter((v) => v.id !== videoId).slice(0, limit);
    }
    // Gäste: die Beliebtesten — aus der zwischengespeicherten Liste, statt alle
    // Videos nach Aufrufen zu sortieren (100 000 Videos: 59 ms). Ist sie nicht
    // voll, ist der Katalog klein und die direkte Abfrage billig; bleibt nach
    // den Filtern zu wenig übrig, ebenso.
    const byViews = async (conditions: SQL[]) =>
      db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...conditions))
        .orderBy(desc(videos.views))
        .limit(limit)
        .all();
    const popular = await popularVideoIds(isShort ? 'short' : 'video', now);
    if (popular.length >= CANDIDATE_LIMITS.popular) {
      const rows = await byViews([...base('list'), inArray(videos.id, popular)]);
      if (rows.length >= limit) return toPublic(rows);
    }
    return toPublic(await byViews(base()));
  }

  // „Angesehen": zuletzt geschaute Videos des Nutzers (Watch-History)
  if (filter === 'angesehen') {
    if (!ctx.userId) return [];
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(watchHistory)
        .innerJoin(videos, eq(watchHistory.videoId, videos.id))
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base('list'), eq(watchHistory.userId, ctx.userId)))
        .orderBy(desc(watchHistory.watchedAt))
        .limit(limit)
        .all(),
    );
  }

  // Themen-Chip: Videos mit genau diesem Tag (die Tags des aktuellen Videos
  // werden im Frontend als eigene Chips angeboten, wie bei YouTube)
  if (filter === 'tag' && ctx.tag) {
    return toPublic(
      await db
        .select({ video: videos, channel: channels })
        .from(videos)
        .innerJoin(videoTags, eq(videoTags.videoId, videos.id))
        .innerJoin(tags, eq(videoTags.tagId, tags.id))
        .innerJoin(channels, eq(videos.channelId, channels.id))
        .where(and(...base('list'), eq(tags.name, ctx.tag)))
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
        .where(and(...base('list'), inArray(videoTags.tagId, tagIds)))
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
    type: isShort ? 'short' : 'video',
    limit: limit + 1,
    hidden,
    hiddenCategoryIds: userHidden.categoryIds,
    hiddenTagNames: userHidden.tagNames,
    blockedIds: blocked,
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

// Videos zu einem Tag (öffentlich). `type` trennt Videos und Shorts — die
// Tag-Seite zeigt beides getrennt (Shorts laufen im Swipe-Feed), und die
// Wiedergabeliste „alle Videos dieses Tags" der Watch-Seite braucht nur Videos.
export async function listVideosByTag(
  tagName: string,
  opts: {
    type?: 'video' | 'short';
    cursor?: number;
    limit?: number;
    hidden?: SensitiveType[];
    blockedIds?: string[];
    viewer?: Viewer;
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 24, 50);
  const now = Date.now();
  // Einstieg über den Tag (eindeutiger Name → video_tags), die Video-Bedingungen
  // nur als FILTER: Sonst las der Planer über den breiten Feed-Index alle
  // öffentlichen Videos und sortierte (100 000 Videos: 79 ms, lib/sqlFilter.ts)
  const conditions = [
    eq(tags.name, tagName.toLowerCase()),
    filterEq(videos.visibility, 'public'),
    filterEq(videos.status, 'ready'),
    or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
    isNull(channels.bannedAt),
    channelViewableSql(opts.viewer ?? null),
    ...sensitiveExclusion(opts.hidden ?? []),
    ...blockedChannelExclusion(opts.blockedIds ?? []),
  ];
  if (opts.type === 'short') conditions.push(filterEq(videos.isShort, true));
  if (opts.type === 'video') conditions.push(filterEq(videos.isShort, false));
  // Cursor = Zeitstempel × 1000 + Zahl der Einträge MIT diesem Zeitstempel, die
  // schon geliefert sind. Der bloße Zeitstempel mit „kleiner als" übersprang an
  // der Seitengrenze alles, was auf dieselbe Millisekunde fällt (Kanal-Import,
  // geplante Veröffentlichung mehrerer Videos zur vollen Stunde). Für Clients
  // bleibt er eine undurchsichtige Zahl; ein Wert unter der Schwelle ist ein
  // alter Zeitstempel-Cursor (offene Seite über ein Update hinweg).
  let skip = 0;
  let cursorAt: number | null = null;
  if (opts.cursor) {
    if (opts.cursor >= TAG_CURSOR_TIE * 1e11) {
      cursorAt = Math.floor(opts.cursor / TAG_CURSOR_TIE);
      skip = opts.cursor % TAG_CURSOR_TIE;
      conditions.push(lte(videos.publishedAt, cursorAt));
    } else {
      conditions.push(lt(videos.publishedAt, opts.cursor));
    }
  }

  const rows = await db
    .select({ video: videos, channel: channels })
    .from(videoTags)
    .innerJoin(tags, eq(videoTags.tagId, tags.id))
    .innerJoin(videos, eq(videoTags.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(...conditions))
    // id (UUIDv7) als fester Tie-Breaker — ohne ihn wäre die Reihenfolge
    // gleicher Zeitstempel zwischen zwei Abfragen nicht stabil
    .orderBy(desc(videos.publishedAt), desc(videos.id))
    .limit(limit + 1)
    .offset(skip)
    .all();

  const page = rows.slice(0, limit);
  const items = await toPublicVideos(page);
  let nextCursor: number | null = null;
  const lastAt = page[page.length - 1]?.video.publishedAt ?? null;
  if (rows.length > limit && lastAt !== null) {
    let ties = 0;
    for (let i = page.length - 1; i >= 0 && page[i]!.video.publishedAt === lastAt; i--) ties++;
    // Die ganze Seite lag noch im Zeitstempel des Cursors: dessen Zähler läuft weiter
    if (lastAt === cursorAt && ties === page.length) ties += skip;
    // Mehr Gleichzeitige, als der Zähler fasst: wie früher mit „kleiner als" weiter
    nextCursor = ties < TAG_CURSOR_TIE ? lastAt * TAG_CURSOR_TIE + ties : lastAt;
  }
  return { items, nextCursor };
}

/** Stellen des Tag-Cursors für den Zähler gleicher Zeitstempel (siehe listVideosByTag). */
const TAG_CURSOR_TIE = 1000;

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

/** Deckel für `listMyVideos({ ids })` — eine Abfrage, kein Katalog-Durchlauf. */
export const MY_VIDEOS_IDS_MAX = 100;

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
    /** nur normale Videos bzw. nur Shorts; undefined = beides */
    type?: 'video' | 'short';
    /**
     * Genau diese Videos (höchstens MY_VIDEOS_IDS_MAX), ohne Paginierung und
     * ohne Suche/Art-Filter — für das Fortschritts-Polling im Studio, das auch
     * Videos auf nachgeladenen Seiten nachziehen muss. Fremde/unbekannte IDs
     * fallen still heraus (dieselbe Kanal-Bedingung wie die Liste).
     */
    ids?: string[];
  } = {},
): Promise<{ items: PublicVideo[]; nextCursor: number | null }> {
  const { progressByVideo } = await import('./transcodeJobs.js');
  const ids = opts.ids ? [...new Set(opts.ids)].slice(0, MY_VIDEOS_IDS_MAX) : null;
  if (ids && ids.length === 0) return { items: [], nextCursor: null };
  const limit = ids ? ids.length : Math.min(opts.limit ?? 30, 100);
  const offset = ids ? 0 : Math.max(opts.offset ?? 0, 0);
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
        ...(ids ? [inArray(videos.id, ids)] : []),
        ...(!ids && opts.q ? [like(videos.title, `%${opts.q.replace(/[%_]/g, '')}%`)] : []),
        // Art-Filter serverseitig — die Paginierung ist OFFSET-basiert, ein
        // Filter im Client würde halbleere Seiten liefern
        ...(!ids && opts.type ? [eq(videos.isShort, opts.type === 'short')] : []),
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
  const items = (
    await toPublicVideos(page.map((v) => ({ video: v, channel: channelMap.get(v.channelId) })))
  ).map((pub) => {
    const p = progress.get(pub.id);
    return p !== undefined ? { ...pub, processingProgress: p } : pub;
  });
  return {
    items,
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}
