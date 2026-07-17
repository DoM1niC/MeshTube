import { and, asc, desc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { channelImportJobs, channels, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { findFreeHandleForImport, type DbChannel } from './channels.js';
import { processImage, saveMediaFile } from './media.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';

export type DbChannelImportJob = typeof channelImportJobs.$inferSelect;

// ── Anlegen (Nutzer-API) ─────────────────────────────────────────────

export async function createChannelImport(
  user: DbUser,
  sourceUrl: string,
  maxVideos: number,
): Promise<DbChannelImportJob> {
  const running = await db
    .select({ id: channelImportJobs.id })
    .from(channelImportJobs)
    .where(and(eq(channelImportJobs.userId, user.id), eq(channelImportJobs.status, 'pending')))
    .all();
  if (running.length >= 3) {
    throw new ApiError(429, 'TOO_MANY_IMPORTS', 'Maximal 3 wartende Kanal-Importe gleichzeitig.');
  }
  const id = uuidv7();
  await db.insert(channelImportJobs).values({
    id,
    userId: user.id,
    sourceUrl,
    maxVideos: Math.min(Math.max(1, maxVideos), 100),
    createdAt: Date.now(),
  });
  return (await db.select().from(channelImportJobs).where(eq(channelImportJobs.id, id)).get())!;
}

export async function listMyChannelImports(userId: string) {
  const rows = await db
    .select({ job: channelImportJobs, channel: channels })
    .from(channelImportJobs)
    .leftJoin(channels, eq(channelImportJobs.channelId, channels.id))
    .where(eq(channelImportJobs.userId, userId))
    .orderBy(desc(channelImportJobs.createdAt))
    .limit(20)
    .all();
  return rows.map(({ job, channel }) => ({
    id: job.id,
    sourceUrl: job.sourceUrl,
    status: job.status,
    error: job.error,
    videosTotal: job.videosTotal,
    videosQueued: job.videosQueued,
    createdAt: job.createdAt,
    channel: channel ? { id: channel.id, handle: channel.handle, name: channel.name } : null,
  }));
}

// ── Runner-Seite ─────────────────────────────────────────────────────

// Atomarer Claim (wie bei Transcode-Jobs)
export async function claimNextChannelImport(runnerId: string): Promise<DbChannelImportJob | null> {
  for (let i = 0; i < 5; i++) {
    const candidate = await db
      .select()
      .from(channelImportJobs)
      .where(eq(channelImportJobs.status, 'pending'))
      .orderBy(asc(channelImportJobs.createdAt))
      .limit(1)
      .get();
    if (!candidate) return null;
    const result = await db
      .update(channelImportJobs)
      .set({ status: 'processing', runnerId, claimedAt: Date.now() })
      .where(and(eq(channelImportJobs.id, candidate.id), eq(channelImportJobs.status, 'pending')));
    if (result.rowsAffected === 0) continue;
    return (await db
      .select()
      .from(channelImportJobs)
      .where(eq(channelImportJobs.id, candidate.id))
      .get())!;
  }
  return null;
}

async function getOwnImportJob(runnerId: string, jobId: string): Promise<DbChannelImportJob> {
  const job = await db
    .select()
    .from(channelImportJobs)
    .where(eq(channelImportJobs.id, jobId))
    .get();
  if (!job || job.runnerId !== runnerId) {
    throw new ApiError(404, 'NOT_FOUND', 'Kanal-Import nicht gefunden oder nicht deiner.');
  }
  return job;
}

// Bild von einer Remote-URL laden und als Kanal-Avatar/-Banner speichern
async function importChannelImage(
  channelId: string,
  url: string,
  kind: 'avatar' | 'banner',
): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 20 * 1024 * 1024) return null;
    const processed = await processImage(
      buf,
      kind === 'avatar' ? { width: 512, height: 512 } : { width: 1920, height: 600 },
    );
    return await saveMediaFile(`channels/${channelId}`, `${kind}-${Date.now()}.webp`, processed);
  } catch {
    return null;
  }
}

export interface ChannelImportMeta {
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  videoUrls: string[];
}

// Runner liefert Kanal-Metadaten + Video-URLs → Kanal anlegen, Video-Importe einreihen
export async function completeChannelImport(
  runnerId: string,
  jobId: string,
  meta: ChannelImportMeta,
): Promise<{ channelId: string; queued: number }> {
  const job = await getOwnImportJob(runnerId, jobId);
  if (job.status !== 'processing') {
    throw new ApiError(409, 'INVALID_STATE', 'Kanal-Import ist nicht in Bearbeitung.');
  }
  const owner = { id: job.userId } as DbUser;

  // Kanal-Limit des Nutzers respektieren
  const settings = await getSettings();
  const ownChannels = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.userId, job.userId))
    .all();
  if (ownChannels.length >= settings.maxChannelsPerUser) {
    await failChannelImport(runnerId, jobId, 'Kanal-Limit des Nutzers erreicht.', true);
    throw new ApiError(403, 'CHANNEL_LIMIT', 'Kanal-Limit erreicht.');
  }

  // Kanal anlegen
  const channelId = uuidv7();
  const handle = await findFreeHandleForImport(meta.name);
  await db.insert(channels).values({
    id: channelId,
    userId: job.userId,
    handle,
    name: meta.name.slice(0, 64),
    description: (meta.description ?? '').slice(0, 1000),
    isDefault: false,
    createdAt: Date.now(),
  });

  // Avatar + Banner übernehmen (best effort)
  const avatarPath = meta.avatarUrl
    ? await importChannelImage(channelId, meta.avatarUrl, 'avatar')
    : null;
  const bannerPath = meta.bannerUrl
    ? await importChannelImage(channelId, meta.bannerUrl, 'banner')
    : null;
  if (avatarPath || bannerPath) {
    await db
      .update(channels)
      .set({
        ...(avatarPath ? { avatarPath } : {}),
        ...(bannerPath ? { bannerPath } : {}),
      })
      .where(eq(channels.id, channelId));
  }

  // Video-Importe einreihen (bestehende Import-Pipeline)
  const urls = meta.videoUrls.slice(0, job.maxVideos);
  const { createImportJob } = await import('./transcodeJobs.js');
  const { reindexVideo } = await import('./search.js');
  let queued = 0;
  for (const url of urls) {
    try {
      const videoId = uuidv7();
      await db.insert(videos).values({
        id: videoId,
        channelId,
        title: `Import: ${new URL(url).hostname}`,
        status: 'queued',
        importedFrom: url,
        createdAt: Date.now(),
      });
      await createImportJob(videoId, url);
      await reindexVideo(videoId).catch(() => {});
      queued++;
    } catch {
      // einzelne kaputte URLs überspringen
    }
  }

  await db
    .update(channelImportJobs)
    .set({
      status: 'done',
      channelId,
      videosTotal: meta.videoUrls.length,
      videosQueued: queued,
      finishedAt: Date.now(),
    })
    .where(eq(channelImportJobs.id, job.id));

  void owner;
  return { channelId, queued };
}

export async function failChannelImport(
  runnerId: string,
  jobId: string,
  error: string,
  final = false,
): Promise<void> {
  const job = await getOwnImportJob(runnerId, jobId);
  const attempts = job.attempts + 1;
  if (final || attempts >= 3) {
    await db
      .update(channelImportJobs)
      .set({ status: 'failed', attempts, error: error.slice(0, 2000), finishedAt: Date.now() })
      .where(eq(channelImportJobs.id, job.id));
  } else {
    await db
      .update(channelImportJobs)
      .set({ status: 'pending', attempts, error: error.slice(0, 2000), runnerId: null })
      .where(eq(channelImportJobs.id, job.id));
  }
}

export type { DbChannel };
