import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import {
  channelImportJobs,
  channelSyncs,
  channels,
  importSkips,
  runners,
  videos,
} from '../db/schema.js';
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
// Welche Inhalte ein Import/Sync holt. 'all' = alles (bisheriges Verhalten).
export type ChannelContentKind = DbChannelImportJob['contentKind'];

// Obergrenze pro Import-/Sync-Lauf — muss zu channelImportCompleteSchema
// (videoUrls max 5000) passen. Größere Kanäle holen den Rest über Folge-Läufe.
export const CHANNEL_IMPORT_HARD_CAP = 5000;
// Runner-Heartbeat weg / Job hängt zu lange → Watchdog reiht neu ein.
const CHANNEL_IMPORT_STALE_MS = 2 * 60_000;
const CHANNEL_IMPORT_MAX_PROCESSING_MS = 30 * 60_000;

// ── Anlegen (Nutzer-API) ─────────────────────────────────────────────

export async function createChannelImport(
  user: DbUser,
  sourceUrl: string,
  maxVideos: number,
  keepInSync = false,
  contentKind: ChannelContentKind = 'all',
): Promise<DbChannelImportJob> {
  const running = await db
    .select({ id: channelImportJobs.id })
    .from(channelImportJobs)
    .where(and(eq(channelImportJobs.userId, user.id), eq(channelImportJobs.status, 'pending')))
    .all();
  if (running.length >= 3) {
    throw new ApiError(429, 'TOO_MANY_IMPORTS', 'Maximal 3 wartende Kanal-Importe gleichzeitig.');
  }
  // Kanal-Limit SOFORT prüfen, nicht erst beim Complete: sonst nimmt der Server
  // den Auftrag an (201), der Runner arbeitet die Kanalseite ab, und erst danach
  // fliegt CHANNEL_LIMIT — der Nutzer sieht nur, dass kein Kanal auftaucht.
  // Offene Erst-Importe zählen mit, weil jeder von ihnen noch einen Kanal anlegt.
  await assertChannelSlotFree(user.id);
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
    // 0 = unbegrenzt (alle), sonst genau so viele; negative → unbegrenzt.
    // Auf HARD_CAP begrenzen, sonst würde der Runner mehr URLs liefern als das
    // Complete-Schema (max 5000) akzeptiert und der Import scheitert komplett.
    maxVideos: maxVideos < 0 ? 0 : Math.min(maxVideos, CHANNEL_IMPORT_HARD_CAP),
    keepInSync,
    contentKind,
    createdAt: Date.now(),
  });
  // Mastodon läuft nicht über den Runner → sofort anstoßen (Backstop: Maintenance-Worker).
  if (source === 'mastodon') void processPendingMastodonImports().catch(() => {});
  return (await db.select().from(channelImportJobs).where(eq(channelImportJobs.id, id)).get())!;
}

// Bereits importierte Quell-URLs eines Kanals (Dedup-Basis für den Sync).
export async function existingImportedUrls(channelId: string): Promise<Set<string>> {
  const rows = await db
    .select({ url: videos.importedFrom })
    .from(videos)
    .where(eq(videos.channelId, channelId))
    .all();
  const set = new Set<string>();
  for (const r of rows) if (r.url) set.add(r.url);
  // … und was endgültig gescheitert und deshalb gelöscht ist (kein zweiter Anlauf)
  const skipped = await db
    .select({ url: importSkips.url })
    .from(importSkips)
    .where(eq(importSkips.channelId, channelId))
    .all();
  for (const r of skipped) set.add(r.url);
  return set;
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
    contentKind: job.contentKind,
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
  // Sync-Modus (targetChannelId) legt keinen neuen Kanal an → Kanal-Limit egal.
  if (job.targetChannelId == null && !(await underChannelLimit(job.userId))) {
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

// Vorabprüfung beim Start eines Kanal-Imports: Ist überhaupt noch ein Platz
// frei? Zählt die bestehenden Kanäle UND die bereits laufenden Erst-Importe
// (jeder legt am Ende einen Kanal an) — sonst nimmt der Server drei Aufträge an,
// von denen nur einer durchkommt.
async function assertChannelSlotFree(userId: string): Promise<void> {
  const settings = await getSettings();
  const own = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.userId, userId))
    .all();
  const openImports = await db
    .select({ id: channelImportJobs.id })
    .from(channelImportJobs)
    .where(
      and(
        eq(channelImportJobs.userId, userId),
        isNull(channelImportJobs.targetChannelId),
        inArray(channelImportJobs.status, ['pending', 'processing']),
      ),
    )
    .all();
  if (own.length + openImports.length >= settings.maxChannelsPerUser) {
    throw new ApiError(
      403,
      'CHANNEL_LIMIT',
      openImports.length > 0
        ? 'Kanal-Limit erreicht — maximal {max} Kanäle pro Nutzer. ({open} Import läuft noch.)'
        : 'Kanal-Limit erreicht — maximal {max} Kanäle pro Nutzer.',
      { max: settings.maxChannelsPerUser, open: openImports.length },
    );
  }
}

interface ImportedChannelData {
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  // pro Video optional vorgegebene Metadaten (Mastodon: Post-Text)
  videos: { url: string; title?: string; description?: string }[];
}

// Video-Importe einreihen (bestehende Import-Pipeline; Metadaten optional vorgegeben).
// contentKind: Hat der Nutzer ausdrücklich „nur Videos" oder „nur Shorts"
// gewählt, wird das als feste Einstufung übernommen (shortPreference) statt der
// Dauer-Heuristik. Sonst wanderte ein 90-Sekunden-Short aus dem Shorts-Reiter
// bei einer 60-s-Grenze in die Videos — und der Import hätte genau das
// gebracht, was der Nutzer NICHT wollte.
async function queueVideoImports(
  channelId: string,
  items: ImportedChannelData['videos'],
  contentKind: ChannelContentKind = 'all',
): Promise<number> {
  const { createImportJob } = await import('./transcodeJobs.js');
  const { reindexVideo } = await import('./search.js');
  let queued = 0;
  const failures: string[] = [];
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
        shortPreference:
          contentKind === 'shorts' ? 'short' : contentKind === 'videos' ? 'video' : 'auto',
        createdAt: Date.now(),
      });
      await createImportJob(videoId, item.url, {
        title: item.title,
        description: item.description,
      });
      await reindexVideo(videoId).catch(() => {});
      queued++;
    } catch (err) {
      // Einzelne kaputte URLs überspringen — aber NICHT stumm: scheitern alle
      // Einträge (z. B. an einer Schema-/Constraint-Änderung), meldet der Import
      // sonst fröhlich „0 Video-Importe eingereiht" und niemand erfährt, warum.
      failures.push(`${item.url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0) {
    console.error(
      `[Kanal-Import] ${failures.length} von ${items.length} Video-Importen konnten nicht eingereiht werden:\n  ${failures.slice(0, 5).join('\n  ')}`,
    );
  }
  return queued;
}

// Job als erledigt markieren + Video-Importe einreihen. Zwei Modi:
//  • job.targetChannelId gesetzt ⇒ SYNC in bestehenden Kanal (Dedup über
//    imported_from, kein neuer Kanal; Name/Beschreibung/Avatar/Banner der Quelle
//    nur bei syncMetadata=true, sonst ignoriert);
//  • sonst ⇒ ERST-IMPORT (legt Kanal an; bei keepInSync gleich Sync einrichten).
// Gemeinsam genutzt von completeChannelImport (yt-dlp) und dem Mastodon-Worker.
async function finalizeChannelImport(
  job: DbChannelImportJob,
  data: ImportedChannelData,
): Promise<{ channelId: string; queued: number }> {
  const syncMode = job.targetChannelId != null;
  let channelId: string;

  if (syncMode) {
    channelId = job.targetChannelId!;
    const exists = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.id, channelId))
      .get();
    if (!exists) {
      // Zielkanal gelöscht → Sync-Job sauber abschließen (nichts zu tun)
      await db
        .update(channelImportJobs)
        .set({ status: 'failed', error: 'Zielkanal nicht mehr vorhanden.', finishedAt: Date.now() })
        .where(eq(channelImportJobs.id, job.id));
      return { channelId, queued: 0 };
    }
    // Metadaten mitsynchronisieren (opt-in pro Kanal): Name/Beschreibung/Avatar/
    // Banner von der Quelle nachziehen. Ohne diesen Schalter bleiben manuelle
    // Anpassungen erhalten (Standardverhalten).
    const syncCfg = await db
      .select({ syncMetadata: channelSyncs.syncMetadata })
      .from(channelSyncs)
      .where(eq(channelSyncs.channelId, channelId))
      .get();
    if (syncCfg?.syncMetadata) {
      const patch: {
        name?: string;
        description?: string;
        avatarPath?: string;
        bannerPath?: string;
      } = {};
      const name = data.name.trim();
      if (name) patch.name = name.slice(0, 64);
      if (data.description != null) patch.description = data.description.slice(0, 1000);
      const avatarPath = data.avatarUrl
        ? await importChannelImage(channelId, data.avatarUrl, 'avatar')
        : null;
      const bannerPath = data.bannerUrl
        ? await importChannelImage(channelId, data.bannerUrl, 'banner')
        : null;
      if (avatarPath) patch.avatarPath = avatarPath;
      if (bannerPath) patch.bannerPath = bannerPath;
      if (Object.keys(patch).length > 0) {
        await db.update(channels).set(patch).where(eq(channels.id, channelId));
        // Name geändert → Suche der Kanal-Videos neu indexieren
        if (patch.name) {
          const { reindexChannelVideos } = await import('./search.js');
          await reindexChannelVideos(channelId).catch(() => {});
        }
      }
    }
  } else {
    channelId = uuidv7();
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
    // Avatar + Banner übernehmen (best effort) — nur beim Erst-Import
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
  }

  // Sync-Modus: bereits importierte Quell-URLs überspringen (Dedup)
  let candidates = data.videos;
  if (syncMode) {
    const seen = await existingImportedUrls(channelId);
    candidates = candidates.filter((v) => !seen.has(v.url));
  }
  // 0 = unbegrenzt, sonst kappen
  const items = job.maxVideos > 0 ? candidates.slice(0, job.maxVideos) : candidates;
  const queued = await queueVideoImports(channelId, items, job.contentKind);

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

  // Sync-Status pflegen bzw. bei keepInSync den Sync einrichten (dyn. Import
  // gegen Zyklus channelSync↔channelImports)
  const sync = await import('./channelSync.js');
  if (syncMode) {
    await sync.markSyncRun(channelId, queued, null);
    // Backfill-Lauf: Cursor weiterrücken bzw. bei erschöpfter Liste abschließen
    if (job.backfillStart !== null) {
      await sync.markBackfillProgress(
        channelId,
        job.backfillStart,
        data.videos.length,
        CHANNEL_IMPORT_HARD_CAP,
      );
    }
  } else if (job.keepInSync) {
    await sync.ensureChannelSyncForImport(channelId, job);
  }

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
  // Schon endgültig gescheitert? Dann NICHT erneut anfassen. Sonst passiert
  // genau das: Der Server lehnt den Complete ab (z. B. CHANNEL_LIMIT) und setzt
  // den Job final auf 'failed' — der Runner meldet denselben Fehler gleich
  // nochmal über /fail, das ihn ohne diese Sperre auf 'pending' zurückdreht und
  // die ganze yt-dlp-Runde ein zweites Mal loslaufen lässt.
  if (job.status === 'failed') return;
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
      .where(and(eq(channelImportJobs.status, 'pending'), eq(channelImportJobs.source, 'mastodon')))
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
  const syncMode = job.targetChannelId != null;
  try {
    const account = await resolveMastodonAccount(job.sourceUrl);
    if (!account) {
      await markImportFailed(job.id, 'Mastodon-Profil nicht gefunden oder nicht erreichbar.', true);
      return;
    }
    // Sync-Modus (bestehender Kanal) prüft kein Kanal-Limit.
    if (!syncMode && !(await underChannelLimit(job.userId))) {
      await markImportFailed(job.id, 'Kanal-Limit des Nutzers erreicht.', true);
      return;
    }
    const vids = await fetchMastodonVideos(account, job.maxVideos, {
      since: job.syncSince ?? undefined,
    });
    if (vids.length === 0) {
      // Im Sync-Modus sind "keine (neuen) Videos" KEIN Fehler → sauber abschließen.
      if (syncMode) {
        await db
          .update(channelImportJobs)
          .set({ status: 'done', channelId: job.targetChannelId, finishedAt: Date.now() })
          .where(eq(channelImportJobs.id, job.id));
        const { markSyncRun } = await import('./channelSync.js');
        await markSyncRun(job.targetChannelId!, 0, null);
        return;
      }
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
    const msg =
      err instanceof Error ? err.message.slice(0, 500) : 'Mastodon-Import fehlgeschlagen.';
    await markImportFailed(job.id, msg, false);
    // Sync-Fehler auch am Sync-Eintrag sichtbar machen (best effort)
    if (syncMode) {
      const { markSyncRun } = await import('./channelSync.js');
      await markSyncRun(job.targetChannelId!, 0, msg).catch(() => {});
    }
  }
}

// Watchdog: yt-dlp-Kanal-Import-/Sync-Jobs, deren Runner verschwunden ist oder
// die zu lange in 'processing' hängen, zurück in die Warteschlange (bis MAX
// Versuche, dann 'failed'). Ohne das würde ein einmal steckengebliebener
// Sync-Job den busy-Guard dauerhaft auslösen und den Kanal nie wieder syncen.
// (Mastodon-Jobs heilt processPendingMastodonImports separat.)
export async function requeueStaleChannelImports(log: FastifyBaseLogger): Promise<void> {
  const now = Date.now();
  const rows = await db
    .select({ job: channelImportJobs, runnerLastSeen: runners.lastSeenAt })
    .from(channelImportJobs)
    .leftJoin(runners, eq(channelImportJobs.runnerId, runners.id))
    .where(and(eq(channelImportJobs.status, 'processing'), eq(channelImportJobs.source, 'ytdlp')))
    .all();
  for (const { job, runnerLastSeen } of rows) {
    const runnerGone = runnerLastSeen === null || runnerLastSeen < now - CHANNEL_IMPORT_STALE_MS;
    const hung = job.claimedAt != null && job.claimedAt < now - CHANNEL_IMPORT_MAX_PROCESSING_MS;
    if (!runnerGone && !hung) continue;
    log.warn({ jobId: job.id }, 'Verwaisten Kanal-Import neu einreihen (Watchdog)');
    await markImportFailed(job.id, 'Runner nicht mehr erreichbar / Job hängt (Watchdog).', false);
  }
}

export type { DbChannel };
