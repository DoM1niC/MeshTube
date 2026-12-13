import { readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { videoEditSpecSchema, type RunnerStoryboard } from '@meshtube/shared';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/index.js';
import { runners, transcodeJobs, videos } from '../db/schema.js';
import { env } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { parseStoredStoryboard } from '../lib/storyboard.js';

export type DbTranscodeJob = typeof transcodeJobs.$inferSelect;

// Unterordner in MEDIA_DIR, in den tus die laufenden Uploads schreibt (siehe
// plugins/upload.ts). Fertige Uploads werden von dort nach videos/<id>/ verschoben.
export const TMP_UPLOAD_SUBDIR = 'tmp-uploads';

const MAX_ATTEMPTS = 3;
// Jobs, deren Runner länger nicht gemeldet hat, gelten als verwaist
const STALE_RUNNER_MS = 2 * 60_000;
// Job ohne Fortschritt = hängengeblieben, auch wenn der Runner noch lebt (z. B.
// complete/fail ging im Server-Neustart verloren). Großzügig, damit lange
// yt-dlp-Downloads/Transcodes nicht fälschlich neu eingereiht werden.
const STALE_JOB_MS = 30 * 60_000;

export function parseEditSpec(
  raw: string | null | undefined,
): import('@meshtube/shared').VideoEditSpec | null {
  if (!raw) return null;
  try {
    return videoEditSpecSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function createTranscodeJob(videoId: string): Promise<void> {
  await db.insert(transcodeJobs).values({
    id: uuidv7(),
    videoId,
    createdAt: Date.now(),
  });
}

export async function createImportJob(
  videoId: string,
  sourceUrl: string,
  // vorgegebene Metadaten (z. B. Mastodon: direkte Datei-URL ohne yt-dlp-Metadaten)
  preset?: { title?: string; description?: string },
): Promise<void> {
  await db.insert(transcodeJobs).values({
    id: uuidv7(),
    videoId,
    type: 'import',
    sourceUrl,
    presetTitle: preset?.title?.slice(0, 120) ?? null,
    presetDescription: preset?.description?.slice(0, 5000) ?? null,
    createdAt: Date.now(),
  });
}

// Untertitel-Job (Whisper auf dem Runner): höchstens EIN offener Job pro
// Video+Sprache; das Video bleibt dabei abspielbar (Status wird nie angefasst).
export async function createCaptionJob(videoId: string, lang: string): Promise<void> {
  const open = await db
    .select({ captionLang: transcodeJobs.captionLang })
    .from(transcodeJobs)
    .where(
      and(
        eq(transcodeJobs.videoId, videoId),
        eq(transcodeJobs.type, 'caption'),
        inArray(transcodeJobs.status, ['pending', 'processing']),
      ),
    )
    .all();
  if (open.some((j) => j.captionLang === lang)) {
    throw new ApiError(
      409,
      'ALREADY_QUEUED',
      'Für diese Sprache läuft bereits eine Transkription.',
    );
  }
  // Alten fehlgeschlagenen Lauf derselben Sprache entfernen — ein erneuter
  // Versuch ersetzt ihn (sonst bliebe die failed-Zeile in der Fortschrittsliste).
  await db
    .delete(transcodeJobs)
    .where(
      and(
        eq(transcodeJobs.videoId, videoId),
        eq(transcodeJobs.type, 'caption'),
        eq(transcodeJobs.captionLang, lang),
        eq(transcodeJobs.status, 'failed'),
      ),
    );
  await db.insert(transcodeJobs).values({
    id: uuidv7(),
    videoId,
    type: 'caption',
    captionLang: lang,
    createdAt: Date.now(),
  });
}

// Offene/fehlgeschlagene Untertitel-Jobs eines Videos — für die Fortschrittsanzeige
// im Studio (das Video selbst bleibt bei Caption-Jobs auf Status 'ready').
export async function listCaptionJobs(
  videoId: string,
): Promise<{ lang: string; status: string; progress: number }[]> {
  const rows = await db
    .select({
      lang: transcodeJobs.captionLang,
      status: transcodeJobs.status,
      progress: transcodeJobs.progress,
    })
    .from(transcodeJobs)
    .where(
      and(
        eq(transcodeJobs.videoId, videoId),
        eq(transcodeJobs.type, 'caption'),
        inArray(transcodeJobs.status, ['pending', 'processing', 'failed']),
      ),
    )
    .all();
  return rows
    .filter((r) => r.lang !== null)
    .map((r) => ({ lang: r.lang!, status: r.status, progress: r.progress ?? 0 }));
}

// Schnittauftrag (Trim/Short-Clip): höchstens EIN offener Job pro Video.
export async function createEditJob(
  videoId: string,
  spec: import('@meshtube/shared').VideoEditSpec,
): Promise<void> {
  // Nur video-verändernde Jobs blockieren einen Schnitt — ein laufender
  // caption-Job fasst das (weiter abspielbare) Video nicht an.
  const open = await db
    .select({ id: transcodeJobs.id })
    .from(transcodeJobs)
    .where(
      and(
        eq(transcodeJobs.videoId, videoId),
        inArray(transcodeJobs.type, ['transcode', 'import', 'edit']),
        inArray(transcodeJobs.status, ['pending', 'processing']),
      ),
    )
    .get();
  if (open) {
    throw new ApiError(409, 'JOB_RUNNING', 'Für dieses Video läuft bereits eine Verarbeitung.');
  }
  await db.insert(transcodeJobs).values({
    id: uuidv7(),
    videoId,
    type: 'edit',
    editSpec: JSON.stringify(spec),
    createdAt: Date.now(),
  });
  await db.update(videos).set({ status: 'queued' }).where(eq(videos.id, videoId));
}

// Ein fehlgeschlagenes Video erneut in die Verarbeitung geben (Admin-Aktion):
// alte Jobs entfernen und je nach Herkunft einen Import- bzw. Transcode-Job neu
// einreihen; Video-Status zurück auf 'queued'.
export async function requeueVideo(videoId: string): Promise<void> {
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  if (video.status !== 'failed') {
    throw new ApiError(
      400,
      'NOT_FAILED',
      'Nur fehlgeschlagene Videos können neu gestartet werden.',
    );
  }
  // ERST prüfen, DANN löschen. Andersherum reißen wir bei Videos ohne eigene
  // Quelle (z. B. Clips: originalPath UND importedFrom sind null, die
  // Arbeitsanweisung steckt einzig in transcode_jobs.editSpec) die letzte Kopie
  // des edit_spec samt Fehler-Log weg und werfen erst danach — das Video wäre
  // dauerhaft unreparierbar. Es gibt hier keine Transaktion, die das zurückrollt.
  if (!video.importedFrom && !video.originalPath) {
    throw new ApiError(
      400,
      'NO_SOURCE',
      'Kein Original bzw. keine Quelle zum erneuten Verarbeiten.',
    );
  }
  await db.delete(transcodeJobs).where(eq(transcodeJobs.videoId, videoId));
  if (video.importedFrom) {
    await createImportJob(videoId, video.importedFrom);
  } else {
    await createTranscodeJob(videoId);
  }
  await db.update(videos).set({ status: 'queued' }).where(eq(videos.id, videoId));
}

// Alle fehlgeschlagenen Videos auf einmal neu einreihen (Admin-Sammelaktion).
// Einzelne Fehlschläge (z. B. Video ohne Original/Quelle) werden übersprungen
// statt geworfen — sonst blockiert ein kaputtes Video den ganzen Rest.
export async function requeueAllFailedVideos(): Promise<{ requeued: number; skipped: number }> {
  const rows = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.status, 'failed'))
    .all();
  let requeued = 0;
  let skipped = 0;
  for (const { id } of rows) {
    try {
      await requeueVideo(id);
      requeued++;
    } catch {
      skipped++;
    }
  }
  return { requeued, skipped };
}

/**
 * Fasst ein Job das Video an (Status queued/processing/failed)? Untertitel- und
 * Vorschaubild-Jobs nicht: Das Video bleibt dabei abspielbar, ein Fehlschlag
 * kostet nur die Spur bzw. die Vorschau.
 */
function touchesVideo(type: DbTranscodeJob['type']): boolean {
  return type !== 'caption' && type !== 'storyboard';
}

/** Was ein Runner beim Abholen kann (`capabilities`). Ältere Runner schicken nichts. */
export type RunnerCapability = 'storyboard';

// Atomar: UPDATE mit status-Bedingung — zwei Runner können nie denselben Job bekommen.
export async function claimNextJob(
  runnerId: string,
  capabilities: readonly RunnerCapability[] = [],
): Promise<{ job: DbTranscodeJob; video: typeof videos.$inferSelect } | null> {
  // Vorschaubild-Jobs nur an Runner, die sie kennen – ein älterer nähme den
  // unbekannten Typ als Transcode und rechnete das ganze Video neu. Und erst,
  // wenn nichts anderes wartet: Nachrüsten darf keinen Upload aufhalten.
  const typeFilter = capabilities.includes('storyboard')
    ? undefined
    : ne(transcodeJobs.type, 'storyboard');
  for (let i = 0; i < 5; i++) {
    const candidate = await db
      .select()
      .from(transcodeJobs)
      .where(and(eq(transcodeJobs.status, 'pending'), typeFilter))
      .orderBy(
        // Erst, was ein Video abspielbar macht, dann Untertitel, zuletzt Vorschaubilder:
        // Nachgerüstete Untertitel dürfen keinen Upload aufhalten.
        asc(
          sql`case ${transcodeJobs.type} when 'storyboard' then 2 when 'caption' then 1 else 0 end`,
        ),
        asc(transcodeJobs.createdAt),
      )
      .limit(1)
      .get();
    if (!candidate) return null;

    const now = Date.now();
    const result = await db
      .update(transcodeJobs)
      .set({ status: 'processing', runnerId, claimedAt: now, lastProgressAt: now, progress: 0 })
      .where(and(eq(transcodeJobs.id, candidate.id), eq(transcodeJobs.status, 'pending')));
    if (result.rowsAffected === 0) continue; // ein anderer Runner war schneller

    // Caption- und Vorschaubild-Jobs lassen das Video abspielbar (Status bleibt ready)
    if (touchesVideo(candidate.type)) {
      await db.update(videos).set({ status: 'processing' }).where(eq(videos.id, candidate.videoId));
    }
    const job = (await db
      .select()
      .from(transcodeJobs)
      .where(eq(transcodeJobs.id, candidate.id))
      .get())!;
    const video = (await db.select().from(videos).where(eq(videos.id, job.videoId)).get())!;
    return { job, video };
  }
  return null;
}

async function getOwnJob(runnerId: string, jobId: string): Promise<DbTranscodeJob> {
  const job = await db.select().from(transcodeJobs).where(eq(transcodeJobs.id, jobId)).get();
  if (!job || job.runnerId !== runnerId) {
    throw new ApiError(404, 'NOT_FOUND', 'Job nicht gefunden oder nicht deiner.');
  }
  return job;
}

// Video zu einem Job, den dieser Runner gerade bearbeitet (für Datei-Transfer).
export async function getOwnJobVideo(
  runnerId: string,
  jobId: string,
): Promise<typeof videos.$inferSelect> {
  const job = await getOwnJob(runnerId, jobId);
  if (job.status !== 'processing') {
    throw new ApiError(409, 'INVALID_STATE', 'Job ist nicht in Bearbeitung.');
  }
  const video = await db.select().from(videos).where(eq(videos.id, job.videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video existiert nicht mehr.');
  return video;
}

// EditSpec eines eigenen Jobs (für den Original-Download der Clip-Quelle)
export async function getOwnJobEditSpec(
  runnerId: string,
  jobId: string,
): Promise<import('@meshtube/shared').VideoEditSpec | null> {
  const job = await getOwnJob(runnerId, jobId);
  return parseEditSpec(job.editSpec);
}

export async function reportProgress(
  runnerId: string,
  jobId: string,
  progress: number,
): Promise<void> {
  const job = await getOwnJob(runnerId, jobId);
  await db
    .update(transcodeJobs)
    .set({
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      lastProgressAt: Date.now(),
    })
    .where(eq(transcodeJobs.id, job.id));
}

export async function completeJob(
  runnerId: string,
  jobId: string,
  meta: {
    durationSeconds: number;
    isShort: boolean;
    // Anzeige-Maße der Quelle (für die AP-„web-video"-URL)
    width?: number;
    height?: number;
    // von Import-Jobs geliefert (yt-dlp-Metadaten + hochgeladenes Original)
    title?: string;
    description?: string;
    tags?: string[];
    originalExt?: string;
    // von Caption-Jobs: Pfad der hochgeladenen VTT relativ zu videos/<id>/
    captionPath?: string;
    // Vorschaubilder beim Spulen (Transcode, Import, Schnitt, Nachrüstung)
    storyboard?: RunnerStoryboard;
  },
): Promise<void> {
  const job = await getOwnJob(runnerId, jobId);
  if (job.status !== 'processing') {
    throw new ApiError(409, 'INVALID_STATE', 'Job ist nicht in Bearbeitung.');
  }
  const video = await db.select().from(videos).where(eq(videos.id, job.videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video existiert nicht mehr.');

  await db
    .update(transcodeJobs)
    .set({ status: 'done', progress: 100, finishedAt: Date.now() })
    .where(eq(transcodeJobs.id, job.id));

  // Untertitel-Job: nur die erzeugte Spur registrieren — Status, HLS und
  // Metadaten des Videos bleiben unangetastet.
  if (job.type === 'caption') {
    if (job.captionLang && meta.captionPath) {
      const { registerCaptionFile } = await import('./captions.js');
      await registerCaptionFile(
        video.id,
        job.captionLang,
        `videos/${video.id}/${meta.captionPath}`,
        true,
      );
      // Sprecherwechsel trägt der KI-Server im Hintergrund nach (falls eingeschaltet)
      const { queueSpeakerSplit } = await import('./captionSpeakers.js');
      queueSpeakerSplit(video.id, job.captionLang);
    }
    return;
  }

  // Vorschaubild-Job: nur den Bildstreifen eintragen, sonst nichts am Video.
  if (job.type === 'storyboard') {
    await replaceStoryboard(video, meta.storyboard ? JSON.stringify(meta.storyboard) : 'none');
    return;
  }

  const importPatch: Partial<typeof videos.$inferInsert> = {};
  if (job.type === 'import') {
    // Vorgegebene Metadaten (Mastodon) haben Vorrang vor den Runner-/yt-dlp-Werten.
    const title = job.presetTitle ?? meta.title;
    const description = job.presetDescription ?? meta.description;
    if (title) importPatch.title = title.slice(0, 120);
    if (description) importPatch.description = description.slice(0, 5000);
  }
  // Import UND Schnitt liefern ein (neues) Original — Pfad UND Größe neu erfassen.
  // Sonst bliebe originalSizeBytes auf der (größeren) Upload-Größe stehen und
  // buildVideoObject föderierte sie als falsche web-video-`size` für die z. B.
  // getrimmte Datei (recordVideoSizes füllt die Spalte nur, wenn sie null ist).
  if ((job.type === 'import' || job.type === 'edit') && meta.originalExt) {
    const relPath = `videos/${video.id}/original.${meta.originalExt}`;
    importPatch.originalPath = relPath;
    const size = await stat(path.join(env.MEDIA_DIR, relPath))
      .then((s) => s.size)
      .catch(() => null);
    if (size != null) importPatch.originalSizeBytes = size;
  }

  // Nutzer-Einstufung schlägt die Runner-Heuristik: 'short'/'video' sind fest,
  // nur 'auto' übernimmt die automatische Erkennung (Dauer-Regel).
  const isShort =
    video.shortPreference === 'short'
      ? true
      : video.shortPreference === 'video'
        ? false
        : meta.isShort;

  await db
    .update(videos)
    .set({
      status: 'ready',
      durationSeconds: Math.round(meta.durationSeconds),
      isShort,
      ...(meta.width != null ? { width: meta.width } : {}),
      ...(meta.height != null ? { height: meta.height } : {}),
      hlsPath: `videos/${video.id}/hls/master.m3u8`,
      // erster automatischer Thumbnail-Kandidat, falls kein eigener gesetzt wurde
      thumbnailPath: video.thumbnailPath ?? `videos/${video.id}/thumbs/thumb-1.webp`,
      publishedAt: video.publishedAt ?? Date.now(),
      ...importPatch,
    })
    .where(eq(videos.id, video.id));
  // Neuer Bildstreifen (bzw. keiner, etwa bei Shorts) – der alte gehört zum alten Material.
  await replaceStoryboard(video, meta.storyboard ? JSON.stringify(meta.storyboard) : null);
  // Solange es verarbeitet wurde, stand im Medien-Wächter „nein" (60 s gecacht) —
  // ohne Verwerfen bekämen Gäste das frisch fertige Video noch bis zu 60 s als 404.
  const { invalidateMediaAccess } = await import('./mediaAccess.js');
  invalidateMediaAccess(video.id);

  if (job.type === 'import' && meta.tags && meta.tags.length > 0) {
    const { setVideoTags } = await import('./videos.js');
    await setVideoTags(video.id, meta.tags.slice(0, 10)).catch(() => {});
  }
  if (job.type === 'import') {
    const { reindexVideo } = await import('./search.js');
    await reindexVideo(video.id).catch(() => {});
  }

  // Auto-Untertitel: wenn im Admin eine Sprache gesetzt ist, nach dem ersten
  // Fertigstellen (Transcode/Import — NICHT bei Schnitten) automatisch einen
  // Whisper-Caption-Job einreihen. Fehlt eine Tonspur, scheitert der Caption-Job
  // folgenlos (Video-Status bleibt unberührt); Dubletten fängt createCaptionJob ab.
  if (job.type === 'transcode' || job.type === 'import') {
    const { getSettings } = await import('./settings.js');
    const settings = await getSettings();
    const autoLang = settings.autoCaptionLang.trim().toLowerCase();
    // Geltungsbereich: 'all' = alle, 'videos' = Shorts ausnehmen, 'shorts' = nur Shorts.
    const scope = settings.autoCaptionScope;
    const inScope =
      scope === 'all' || (scope === 'videos' && !isShort) || (scope === 'shorts' && isShort);
    if (autoLang && inScope) await createCaptionJob(video.id, autoLang).catch(() => {});
  }

  // Neues öffentliches Video an Follower föderieren (ActivityPub)
  const readyVideo = await db.select().from(videos).where(eq(videos.id, video.id)).get();
  if (readyVideo) {
    const { federateVideo } = await import('./federation.js');
    const { findChannelById } = await import('./channels.js');
    const channel = await findChannelById(readyVideo.channelId);
    if (channel) {
      // Ein Schnitt ist eine Aktualisierung eines bestehenden Objekts
      await federateVideo(readyVideo, channel, job.type === 'edit' ? 'Update' : 'Create').catch(
        () => {},
      );
    }
  }

  // Lokale Abonnenten benachrichtigen (bei geplanter Veröffentlichung
  // übernimmt später der Maintenance-Watchdog) — Fehler brechen complete nie.
  const { notifyFollowersOfVideo } = await import('./notifications.js');
  await notifyFollowersOfVideo(video.id).catch(() => {});

  // Livestream-Aufnahme (VOD) fertig → Kanal-Inhaber benachrichtigen
  const { VOD_SOURCE_MARKER } = await import('./liveRecordings.js');
  if (readyVideo?.importedFrom === VOD_SOURCE_MARKER) {
    const { notifyOwnerVodReady } = await import('./notifications.js');
    await notifyOwnerVodReady(video.id).catch(() => {});
  }

  // Kontingent-Buchhaltung: echten Plattenverbrauch (Original + HLS + Thumbs)
  // erfassen; bei Importen auch die Originalgröße nachtragen.
  const { recordVideoSizes } = await import('./quota.js');
  await recordVideoSizes(video.id);
}

// Runner-Konsolenausgabe eines Jobs anhängen (best effort — Logging darf den
// Job nie stören). Tail auf MAX_LOG_BYTES gedeckelt.
const MAX_LOG_BYTES = 64 * 1024;
export async function appendJobLog(
  runnerId: string,
  jobId: string,
  lines: string[],
): Promise<void> {
  if (lines.length === 0) return;
  const job = await db
    .select({ log: transcodeJobs.log, runnerId: transcodeJobs.runnerId })
    .from(transcodeJobs)
    .where(eq(transcodeJobs.id, jobId))
    .get();
  // Nur der Runner, der den Job hält (falls schon zugewiesen), darf schreiben.
  if (!job || (job.runnerId !== null && job.runnerId !== runnerId)) return;
  const addition = lines.join('\n');
  let next = job.log ? `${job.log}\n${addition}` : addition;
  if (next.length > MAX_LOG_BYTES) {
    // Tail behalten, an der nächsten Zeilengrenze abschneiden (sauberer Anfang).
    next = next.slice(next.length - MAX_LOG_BYTES);
    const nl = next.indexOf('\n');
    if (nl > 0) next = next.slice(nl + 1);
  }
  await db.update(transcodeJobs).set({ log: next }).where(eq(transcodeJobs.id, jobId));
}

// Letzte Jobs (Runner-Admin-Tab): Liste mit Video-Titel + Kurz-Status; das Log
// selbst wird pro Job separat über getJobLog geladen (Liste bleibt schlank).
type JobRow = {
  id: string;
  videoId: string;
  videoTitle: string | null;
  type: string;
  status: string;
  progress: number;
  attempts: number;
  error: string | null;
  runnerId: string | null;
  createdAt: number;
  finishedAt: number | null;
  hasLog: boolean;
};

export async function listRecentJobs(
  opts: {
    status?: 'pending' | 'processing' | 'done' | 'failed';
    offset?: number;
    limit?: number;
  } = {},
): Promise<{ items: JobRow[]; nextCursor: number | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  // Gesamtansicht (kein Filter): aktive Jobs nach oben holen, damit laufende und
  // wartende Jobs nicht unter fertigen begraben werden (sonst „fehlen" sie auf
  // Seite 1). Bei gesetztem Status-Filter ist der CASE konstant → reine
  // createdAt-Sortierung. id als stabiler Tiebreaker für die Offset-Pagination.
  const statusRank = sql<number>`case ${transcodeJobs.status} when 'processing' then 0 when 'pending' then 1 when 'failed' then 2 else 3 end`;
  const rows = await db
    .select({
      id: transcodeJobs.id,
      videoId: transcodeJobs.videoId,
      videoTitle: videos.title,
      type: transcodeJobs.type,
      status: transcodeJobs.status,
      progress: transcodeJobs.progress,
      attempts: transcodeJobs.attempts,
      error: transcodeJobs.error,
      runnerId: transcodeJobs.runnerId,
      createdAt: transcodeJobs.createdAt,
      finishedAt: transcodeJobs.finishedAt,
      hasLog: sql<number>`(${transcodeJobs.log} is not null and ${transcodeJobs.log} != '')`,
    })
    .from(transcodeJobs)
    .leftJoin(videos, eq(videos.id, transcodeJobs.videoId))
    .where(opts.status ? eq(transcodeJobs.status, opts.status) : undefined)
    .orderBy(asc(statusRank), desc(transcodeJobs.createdAt), desc(transcodeJobs.id))
    .limit(limit + 1)
    .offset(offset)
    .all();
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ ...r, hasLog: Number(r.hasLog) === 1 })),
    nextCursor: rows.length > limit ? offset + limit : null,
  };
}

// Einen Job manuell zurücksetzen (Admin): egal welcher Status → zurück in die
// Warteschlange, Versuche/Fehler/Fortschritt genullt, Runner-Zuordnung gelöst.
// Löst festhängende „processing"-Jobs auch ohne Watchdog. Gibt die videoId
// zurück (für den Audit-Log) bzw. null, wenn der Job nicht existiert.
export async function requeueJob(jobId: string): Promise<string | null> {
  const job = await db.select().from(transcodeJobs).where(eq(transcodeJobs.id, jobId)).get();
  if (!job) return null;
  await db
    .update(transcodeJobs)
    .set({
      status: 'pending',
      runnerId: null,
      progress: 0,
      attempts: 0,
      error: null,
      finishedAt: null,
    })
    .where(eq(transcodeJobs.id, jobId));
  // Caption-/Vorschaubild-Jobs fassen den Video-Status nicht an; alle anderen zurück auf queued.
  if (touchesVideo(job.type)) {
    await db.update(videos).set({ status: 'queued' }).where(eq(videos.id, job.videoId));
  }
  return job.videoId;
}

// Voller Log + Metadaten eines EINZELNEN Jobs (Runner-Admin-Tab).
export async function getJobLog(jobId: string): Promise<{
  id: string;
  videoId: string;
  type: string;
  status: string;
  progress: number;
  attempts: number;
  error: string | null;
  log: string | null;
  createdAt: number;
  finishedAt: number | null;
} | null> {
  const job = await db.select().from(transcodeJobs).where(eq(transcodeJobs.id, jobId)).get();
  if (!job) return null;
  return {
    id: job.id,
    videoId: job.videoId,
    type: job.type,
    status: job.status,
    progress: job.progress,
    attempts: job.attempts,
    error: job.error,
    log: job.log,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

// Neuestes Job-Log eines Videos für die Admin-Nachprüfung.
export async function getVideoTranscodeLog(videoId: string): Promise<{
  type: string;
  status: string;
  error: string | null;
  log: string | null;
  attempts: number;
  createdAt: number;
} | null> {
  const job = await db
    .select()
    .from(transcodeJobs)
    .where(eq(transcodeJobs.videoId, videoId))
    .orderBy(desc(transcodeJobs.createdAt))
    .limit(1)
    .get();
  if (!job) return null;
  return {
    type: job.type,
    status: job.status,
    error: job.error,
    log: job.log,
    attempts: job.attempts,
    createdAt: job.createdAt,
  };
}

// Fehlschlag/Stillstand eines bereits geladenen Jobs behandeln: unter
// MAX_ATTEMPTS zurück in die Warteschlange, sonst endgültig failed. Nimmt den Job
// direkt (keine getOwnJob-/Runner-Zuordnung) — so lassen sich auch verwaiste
// „processing"-Jobs ohne runnerId freigeben. Alle Job-Updates sind auf
// status='processing' bedingt → parallele Watchdog-Ticks doppeln nichts.
export async function markJobFailedOrRetry(job: DbTranscodeJob, error: string): Promise<void> {
  const attempts = job.attempts + 1;
  const stillProcessing = and(eq(transcodeJobs.id, job.id), eq(transcodeJobs.status, 'processing'));
  if (attempts >= MAX_ATTEMPTS) {
    await db
      .update(transcodeJobs)
      .set({ status: 'failed', attempts, error: error.slice(0, 2000), finishedAt: Date.now() })
      .where(stillProcessing);
    // Fehlgeschlagener TRIM: das alte Material ist unangetastet → Video bleibt
    // abspielbar (ready). Clips/Transcodes/Importe haben nichts → failed.
    // Caption- und Vorschaubild-Jobs fassen das Video gar nicht an.
    if (touchesVideo(job.type)) {
      const spec = parseEditSpec(job.editSpec);
      const failedStatus = job.type === 'edit' && spec?.kind === 'trim' ? 'ready' : 'failed';
      await db.update(videos).set({ status: failedStatus }).where(eq(videos.id, job.videoId));
    }
  } else {
    // zurück in die Warteschlange für einen erneuten Versuch
    await db
      .update(transcodeJobs)
      .set({
        status: 'pending',
        attempts,
        error: error.slice(0, 2000),
        runnerId: null,
        progress: 0,
      })
      .where(stillProcessing);
    if (touchesVideo(job.type)) {
      await db.update(videos).set({ status: 'queued' }).where(eq(videos.id, job.videoId));
    }
  }
  // Vorschaubild endgültig gescheitert: merken, sonst reihte die Nachrüstung es
  // stündlich wieder ein.
  if (attempts >= MAX_ATTEMPTS && job.type === 'storyboard') {
    await db
      .update(videos)
      .set({ storyboard: 'none' })
      .where(and(eq(videos.id, job.videoId), isNull(videos.storyboard)));
  }
}

export async function failJob(runnerId: string, jobId: string, error: string): Promise<void> {
  const job = await getOwnJob(runnerId, jobId);
  await markJobFailedOrRetry(job, error);
}

// Watchdog (BullMQ-Repeat-Job): hängende Transcode-Jobs wieder freigeben — sowohl
// bei totem Runner ALS AUCH bei Stillstand (Runner lebt, hat den Job aber
// fallengelassen; z. B. wenn complete/fail im Server-Neustart verloren ging).
export async function requeueStaleJobs(log: FastifyBaseLogger): Promise<void> {
  const now = Date.now();
  const staleRunnerBefore = now - STALE_RUNNER_MS;
  const staleJobBefore = now - STALE_JOB_MS;
  const activeJobs = await db
    .select({ job: transcodeJobs, runnerLastSeen: runners.lastSeenAt })
    .from(transcodeJobs)
    .leftJoin(runners, eq(transcodeJobs.runnerId, runners.id))
    .where(eq(transcodeJobs.status, 'processing'))
    .all();

  for (const { job, runnerLastSeen } of activeJobs) {
    const runnerDead = runnerLastSeen === null || runnerLastSeen < staleRunnerBefore;
    // caption-Jobs (Whisper) melden während der Transkription keinen Fortschritt
    // und dürfen NICHT als „Stillstand" neu eingereiht werden — sonst würde eine
    // lange Transkription (großes Modell/CPU) endlos requeued. Nur bei totem
    // Runner freigeben.
    const stalled =
      job.type !== 'caption' &&
      (job.lastProgressAt ?? job.claimedAt ?? job.createdAt) < staleJobBefore;
    if (!runnerDead && !stalled) continue;
    const reason = runnerDead ? 'Runner nicht mehr erreichbar' : 'kein Fortschritt (Stillstand)';
    log.warn(
      { jobId: job.id, videoId: job.videoId, reason },
      'Hängenden Transcode-Job neu einreihen',
    );
    // Job DIREKT freigeben (auch ohne runnerId) und Fehler EINZELN abfangen —
    // sonst würde ein einziger problematischer Job den ganzen Sweep abbrechen,
    // und alle folgenden hängenden Jobs blieben für immer stehen.
    await markJobFailedOrRetry(job, `${reason} (Watchdog)`).catch((err) =>
      log.warn({ err, jobId: job.id }, 'Neu-Einreihen eines hängenden Jobs fehlgeschlagen'),
    );
  }
}

/** So lange darf ein frisch geclaimter Job dem Runner noch unbekannt sein (Antwort unterwegs) */
const CLAIM_GRACE_MS = 60_000;

/**
 * Der Runner meldet im Heartbeat, woran er arbeitet. Was ihm hier noch als
 * „processing" zugeschrieben ist, er aber nicht (mehr) kennt, hat er
 * fallengelassen — typisch: Neustart mitten im Job (Update). Ohne das blieben
 * solche Jobs 30 min liegen, Untertitel-Jobs sogar für immer: Der Watchdog
 * nimmt sie vom Stillstand aus, und der Runner lebt ja. Ein hängender
 * Untertitel-Job hält außerdem das ganze Nachrüsten an.
 */
export async function releaseDroppedJobs(
  runnerId: string,
  known: string[],
  log: FastifyBaseLogger,
): Promise<void> {
  const claimedBefore = Date.now() - CLAIM_GRACE_MS;
  const mine = await db
    .select()
    .from(transcodeJobs)
    .where(and(eq(transcodeJobs.runnerId, runnerId), eq(transcodeJobs.status, 'processing')))
    .all();
  for (const job of mine) {
    if (known.includes(job.id) || (job.claimedAt ?? 0) > claimedBefore) continue;
    log.warn(
      { jobId: job.id, videoId: job.videoId },
      'Vom Runner fallengelassenen Job neu einreihen',
    );
    await markJobFailedOrRetry(job, 'Runner hat den Job fallengelassen (Neustart)').catch((err) =>
      log.warn({ err, jobId: job.id }, 'Neu-Einreihen eines fallengelassenen Jobs fehlgeschlagen'),
    );
  }
}

// Aufräumen: verlassene Upload-Entwürfe (> 24 h alt, nie fertig hochgeladen) löschen.
export async function cleanupAbandonedUploads(log: FastifyBaseLogger): Promise<void> {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const abandoned = await db
    .select({ id: videos.id })
    .from(videos)
    .where(and(eq(videos.status, 'uploading'), lt(videos.createdAt, cutoff)))
    .all();
  for (const video of abandoned) {
    log.info({ videoId: video.id }, 'Verlassenen Upload-Entwurf löschen');
    const { deleteMediaDir } = await import('./media.js');
    await deleteMediaDir(`videos/${video.id}`);
    await db.delete(videos).where(eq(videos.id, video.id));
  }
  // Danach die tus-Fragmente im tmp-Ordner aufräumen — die überleben das Löschen
  // des Entwurfs oben (dort liegt bei nie abgeschlossenen Uploads noch gar keine
  // videos/<id>/-Datei) und würden sonst für immer liegen bleiben.
  await cleanupAbandonedUploadFragments(cutoff, log).catch((err) =>
    log.warn({ err }, 'tmp-Upload-Aufräumen fehlgeschlagen'),
  );
}

// Aufräumen: angefangene tus-Upload-Fragmente in MEDIA_DIR/tmp-uploads/. tus legt
// je Upload zwei Dateien an: <id> (Daten) + <id>.json (Metadaten, enthält videoId).
// Wird ein Upload nie abgeschlossen (Tab zu, Netz weg), bleiben beide liegen —
// onUploadFinish (das sie nach videos/<id>/ verschiebt) läuft dann nie.
//
// Gelöscht wird ein Fragment, sobald sein Entwurf weg ist (verwaist → sofort,
// egal wie alt) ODER der Entwurf älter als der Cutoff ist. Ein noch laufender,
// evtl. fortsetzbarer Upload (Entwurf existiert + jung) bleibt unangetastet.
async function cleanupAbandonedUploadFragments(
  cutoff: number,
  log: FastifyBaseLogger,
): Promise<void> {
  const tmpDir = path.join(env.MEDIA_DIR, TMP_UPLOAD_SUBDIR);
  let entries: string[];
  try {
    entries = await readdir(tmpDir);
  } catch {
    return; // Ordner existiert noch nicht → nichts zu tun
  }
  const isJson = (name: string) => name.endsWith('.json');
  for (const id of entries.filter((name) => !isJson(name))) {
    const dataPath = path.join(tmpDir, id);
    const jsonPath = path.join(tmpDir, `${id}.json`);
    let videoId: string | undefined;
    try {
      const meta = JSON.parse(await readFile(jsonPath, 'utf8')) as {
        metadata?: { videoId?: string };
      };
      videoId = meta.metadata?.videoId ?? undefined;
    } catch {
      // keine/kaputte Metadaten → unten allein nach Alter entscheiden
    }
    if (videoId) {
      const draft = await db
        .select({ createdAt: videos.createdAt, status: videos.status })
        .from(videos)
        .where(eq(videos.id, videoId))
        .get();
      // Noch laufender, evtl. fortsetzbarer Upload → behalten
      if (draft && draft.status === 'uploading' && draft.createdAt >= cutoff) continue;
    } else {
      const mtime = await stat(dataPath)
        .then((s) => s.mtimeMs)
        .catch(() => 0);
      if (mtime >= cutoff) continue; // ohne Metadaten nur alte Fragmente entfernen
    }
    log.info({ uploadId: id, videoId }, 'Verwaistes Upload-Fragment löschen');
    await rm(dataPath, { force: true });
    await rm(jsonPath, { force: true });
  }
  // Verwaiste Metadaten ohne Datendatei (z. B. Absturz zwischen rename + rm)
  for (const name of entries.filter(isJson)) {
    if (!entries.includes(name.slice(0, -'.json'.length))) {
      await rm(path.join(tmpDir, name), { force: true });
    }
  }
}

// Für die Studio-Ansicht: Fortschritt laufender Jobs je Video.
export async function progressByVideo(videoIds: string[]): Promise<Map<string, number>> {
  if (videoIds.length === 0) return new Map();
  const rows = await db
    .select({ videoId: transcodeJobs.videoId, progress: transcodeJobs.progress })
    .from(transcodeJobs)
    .where(and(eq(transcodeJobs.status, 'processing'), inArray(transcodeJobs.videoId, videoIds)))
    .all();
  return new Map(rows.map((r) => [r.videoId, r.progress]));
}

// Aufräumen: sehr alte pending-Jobs zählen (fürs Admin-Dashboard später)
export async function pendingJobCount(): Promise<number> {
  const row = await db
    .select({ count: sql<number>`count(*)` })
    .from(transcodeJobs)
    .where(eq(transcodeJobs.status, 'pending'))
    .get();
  return row?.count ?? 0;
}

export async function oldPendingJobsExist(olderThanMs: number): Promise<boolean> {
  const row = await db
    .select({ id: transcodeJobs.id })
    .from(transcodeJobs)
    .where(
      and(
        eq(transcodeJobs.status, 'pending'),
        lt(transcodeJobs.createdAt, Date.now() - olderThanMs),
      ),
    )
    .limit(1)
    .get();
  return row !== undefined;
}

/** Bildstreifen eines Videos setzen und die alte Datei entfernen (Name trägt einen Zeitstempel). */
async function replaceStoryboard(
  video: Pick<typeof videos.$inferSelect, 'id' | 'storyboard'>,
  next: string | null,
): Promise<void> {
  await db.update(videos).set({ storyboard: next }).where(eq(videos.id, video.id));
  const oldPath = parseStoredStoryboard(video.storyboard)?.path;
  const newPath = parseStoredStoryboard(next)?.path;
  if (oldPath && oldPath !== newPath) {
    await rm(path.join(env.MEDIA_DIR, 'videos', video.id, oldPath), { force: true }).catch(
      () => {},
    );
  }
}
