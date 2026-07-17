import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { channelImportJobs, channels, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import {
  fetchMastodonVideos,
  isMastodonProfileUrl,
  resolveMastodonAccount,
} from '../lib/mastodon.js';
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
  // Mastodon-Profil? Dann serverseitig holen (yt-dlp kann Mastodon nicht), sonst
  // yt-dlp im Runner. Erkennung: /@user-Pfad + funktionierende Mastodon-Lookup-API
  // (schließt YouTube aus, das ebenfalls /@handle nutzt).
  const source = (await isMastodonProfileUrl(sourceUrl).catch(() => false)) ? 'mastodon' : 'ytdlp';
  const id = uuidv7();
  await db.insert(channelImportJobs).values({
    id,
    userId: user.id,
    sourceUrl,
    source,
    maxVideos: Math.min(Math.max(1, maxVideos), 100),
    createdAt: Date.now(),
  });
  // Mastodon läuft nicht über den Runner → sofort anstoßen (Backstop: Maintenance-Worker).
  if (source === 'mastodon') void processPendingMastodonImports().catch(() => {});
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
      .where(
        and(
          eq(channelImportJobs.status, 'pending'),
          // Mastodon-Jobs holt der Server selbst — der Runner überspringt sie.
          eq(channelImportJobs.source, 'ytdlp'),
        ),
      )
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
  if (!(await underChannelLimit(job.userId))) {
    await failChannelImport(runnerId, jobId, 'Kanal-Limit des Nutzers erreicht.', true);
    throw new ApiError(403, 'CHANNEL_LIMIT', 'Kanal-Limit erreicht.');
  }
  return finalizeChannelImport(job, {
    name: meta.name,
    description: meta.description,
    avatarUrl: meta.avatarUrl,
    bannerUrl: meta.bannerUrl,
    videos: meta.videoUrls.map((url) => ({ url })),
  });
}

async function underChannelLimit(userId: string): Promise<boolean> {
  const settings = await getSettings();
  const own = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.userId, userId))
    .all();
  return own.length < settings.maxChannelsPerUser;
}

interface ImportedChannelData {
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  // pro Video optional vorgegebene Metadaten (Mastodon: Post-Text)
  videos: { url: string; title?: string; description?: string }[];
}

// Kanal anlegen + Video-Importe einreihen + Job als erledigt markieren.
// Gemeinsam genutzt von completeChannelImport (yt-dlp) und dem Mastodon-Worker.
async function finalizeChannelImport(
  job: DbChannelImportJob,
  data: ImportedChannelData,
): Promise<{ channelId: string; queued: number }> {
  const channelId = uuidv7();
  const handle = await findFreeHandleForImport(data.name);
  await db.insert(channels).values({
    id: channelId,
    userId: job.userId,
    handle,
    name: data.name.slice(0, 64) || 'Import',
    description: (data.description ?? '').slice(0, 1000),
    isDefault: false,
    createdAt: Date.now(),
  });

  // Avatar + Banner übernehmen (best effort)
  const avatarPath = data.avatarUrl
    ? await importChannelImage(channelId, data.avatarUrl, 'avatar')
    : null;
  const bannerPath = data.bannerUrl
    ? await importChannelImage(channelId, data.bannerUrl, 'banner')
    : null;
  if (avatarPath || bannerPath) {
    await db
      .update(channels)
      .set({ ...(avatarPath ? { avatarPath } : {}), ...(bannerPath ? { bannerPath } : {}) })
      .where(eq(channels.id, channelId));
  }

  // Video-Importe einreihen (bestehende Import-Pipeline; Metadaten optional vorgegeben)
  const items = data.videos.slice(0, job.maxVideos);
  const { createImportJob } = await import('./transcodeJobs.js');
  const { reindexVideo } = await import('./search.js');
  let queued = 0;
  for (const item of items) {
    try {
      const videoId = uuidv7();
      await db.insert(videos).values({
        id: videoId,
        channelId,
        title: (item.title ?? `Import: ${new URL(item.url).hostname}`).slice(0, 120),
        description: (item.description ?? '').slice(0, 5000),
        status: 'queued',
        importedFrom: item.url,
        createdAt: Date.now(),
      });
      await createImportJob(videoId, item.url, {
        title: item.title,
        description: item.description,
      });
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
      videosTotal: data.videos.length,
      videosQueued: queued,
      finishedAt: Date.now(),
    })
    .where(eq(channelImportJobs.id, job.id));

  return { channelId, queued };
}

export async function failChannelImport(
  runnerId: string,
  jobId: string,
  error: string,
  final = false,
): Promise<void> {
  const job = await getOwnImportJob(runnerId, jobId);
  await markImportFailed(job.id, error, final);
}

// Job als fehlgeschlagen/erneut-pending markieren — ohne Runner-Bindung (Mastodon).
async function markImportFailed(jobId: string, error: string, final: boolean): Promise<void> {
  const job = await db
    .select()
    .from(channelImportJobs)
    .where(eq(channelImportJobs.id, jobId))
    .get();
  if (!job) return;
  const attempts = job.attempts + 1;
  if (final || attempts >= 3) {
    await db
      .update(channelImportJobs)
      .set({ status: 'failed', attempts, error: error.slice(0, 2000), finishedAt: Date.now() })
      .where(eq(channelImportJobs.id, jobId));
  } else {
    await db
      .update(channelImportJobs)
      .set({ status: 'pending', attempts, error: error.slice(0, 2000), runnerId: null })
      .where(eq(channelImportJobs.id, jobId));
  }
}

// ── Mastodon-Import (serverseitig, ohne Runner) ──────────────────────

let mastodonRunning = false;

/**
 * Verarbeitet wartende Mastodon-Kanal-Importe. Wird beim Anlegen sofort
 * angestoßen und zusätzlich vom Maintenance-Worker (Backstop) aufgerufen.
 */
export async function processPendingMastodonImports(): Promise<void> {
  if (mastodonRunning) return; // kein paralleler Doppellauf im selben Prozess
  mastodonRunning = true;
  try {
    // Bei Crash hängengebliebene Jobs (processing setzt claimedAt) nach 10 min
    // zurück in die Warteschlange
    await db
      .update(channelImportJobs)
      .set({ status: 'pending', runnerId: null })
      .where(
        and(
          eq(channelImportJobs.source, 'mastodon'),
          eq(channelImportJobs.status, 'processing'),
          lt(channelImportJobs.claimedAt, Date.now() - 10 * 60_000),
        ),
      );

    for (let i = 0; i < 5; i++) {
      const job = await claimNextMastodonImport();
      if (!job) break;
      await runMastodonImport(job);
    }
  } finally {
    mastodonRunning = false;
  }
}

async function claimNextMastodonImport(): Promise<DbChannelImportJob | null> {
  for (let i = 0; i < 5; i++) {
    const candidate = await db
      .select()
      .from(channelImportJobs)
      .where(
        and(eq(channelImportJobs.status, 'pending'), eq(channelImportJobs.source, 'mastodon')),
      )
      .orderBy(asc(channelImportJobs.createdAt))
      .limit(1)
      .get();
    if (!candidate) return null;
    const result = await db
      .update(channelImportJobs)
      .set({ status: 'processing', runnerId: 'server:mastodon', claimedAt: Date.now() })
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

async function runMastodonImport(job: DbChannelImportJob): Promise<void> {
  try {
    const account = await resolveMastodonAccount(job.sourceUrl);
    if (!account) {
      await markImportFailed(job.id, 'Mastodon-Profil nicht gefunden oder nicht erreichbar.', true);
      return;
    }
    if (!(await underChannelLimit(job.userId))) {
      await markImportFailed(job.id, 'Kanal-Limit des Nutzers erreicht.', true);
      return;
    }
    const vids = await fetchMastodonVideos(account, job.maxVideos);
    if (vids.length === 0) {
      await markImportFailed(job.id, 'Keine Video-Posts in diesem Profil gefunden.', true);
      return;
    }
    await finalizeChannelImport(job, {
      name: account.displayName,
      description: account.note,
      avatarUrl: account.avatarUrl ?? undefined,
      bannerUrl: account.headerUrl ?? undefined,
      videos: vids,
    });
  } catch (err) {
    await markImportFailed(
      job.id,
      err instanceof Error ? err.message.slice(0, 500) : 'Mastodon-Import fehlgeschlagen.',
      false,
    );
  }
}

export type { DbChannel };
