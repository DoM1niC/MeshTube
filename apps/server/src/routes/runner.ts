import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { findRunnerByToken, touchRunner, type DbRunner } from '../services/runners.js';
import { asrConfigForRunner } from '../services/ai.js';
import { getSettings } from '../services/settings.js';
import { runnerStoryboardSchema, type TranscodeConfig } from '@meshtube/shared';
import {
  claimNextChannelImport,
  completeChannelImport,
  failChannelImport,
} from '../services/channelImports.js';
import {
  appendJobLog,
  claimNextJob,
  completeJob,
  failJob,
  getOwnJobEditSpec,
  getOwnJobVideo,
  parseEditSpec,
  reportProgress,
  type RunnerCapability,
} from '../services/transcodeJobs.js';
import { findVideoById } from '../services/videos.js';

declare module 'fastify' {
  interface FastifyRequest {
    runner: DbRunner | null;
  }
}

const progressSchema = z.object({ progress: z.number().min(0).max(100) });
const completeSchema = z.object({
  durationSeconds: z.number().min(0),
  isShort: z.boolean(),
  width: z.number().int().min(0).optional(),
  height: z.number().int().min(0).optional(),
  title: z.string().max(300).optional(),
  description: z.string().max(20000).optional(),
  // Roh-Tags vom Import (yt-dlp) dürfen lang/viele sein — hier großzügig
  // begrenzen statt hart abzulehnen, sonst scheitert der GANZE Job an einem
  // einzigen langen Tag (Runner-Retry-Schleife). Der Server normalisiert danach:
  // normalizeTag verwirft Tags > 30 Zeichen, completeJob behält nur die ersten 10.
  tags: z.array(z.string().max(500)).max(100).optional(),
  originalExt: z.enum(['mp4', 'mkv', 'webm', 'mov']).optional(),
  // Caption-Jobs: Pfad der hochgeladenen VTT (relativ zu videos/<id>/)
  captionPath: z
    .string()
    .max(200)
    .regex(/^captions\/[a-z0-9][a-z0-9.-]*\.vtt$/)
    .optional(),
  // Vorschaubilder beim Spulen (Bildstreifen unter thumbs/)
  storyboard: runnerStoryboardSchema.optional(),
});
// Ältere Runner schicken beim Abholen nichts – dann keine Job-Typen, die sie nicht kennen.
const claimSchema = z
  .object({ capabilities: z.array(z.string().max(40)).max(20).optional() })
  .optional();
const failSchema = z.object({ error: z.string().max(4000) });
const logSchema = z.object({ lines: z.array(z.string().max(4000)).max(200) });
// Ergebnis-Dateien dürfen nur in diese Pfade geschrieben werden
const RESULT_PATH_PATTERN =
  /^((hls|thumbs)\/[a-zA-Z0-9_\-./]+|captions\/[a-z0-9][a-z0-9.-]*\.vtt|original\.(mp4|mkv|webm|mov))$/;

const runnerRoutes: FastifyPluginAsync = async (app) => {
  app.decorateRequest('runner', null);

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
    const runner = token ? await findRunnerByToken(token) : undefined;
    if (!runner) {
      return reply
        .code(401)
        .send({ error: { code: 'UNAUTHORIZED', message: 'Ungültiger Runner-Token.' } });
    }
    req.runner = runner;
    await touchRunner(runner.id);
  });

  // Für den rohen Datei-Upload darf Fastify den Body nicht parsen
  app.addContentTypeParser('application/octet-stream', (_req, _payload, done) => done(null));

  app.post('/heartbeat', async (req, reply) => {
    // Neuere Runner melden, woran sie arbeiten — was der Server ihnen darüber
    // hinaus zuschreibt, haben sie fallengelassen (Neustart mitten im Job).
    const body = z.object({ jobs: z.array(z.string()).max(64) }).safeParse(req.body ?? {});
    if (body.success) {
      const { releaseDroppedJobs } = await import('../services/transcodeJobs.js');
      await releaseDroppedJobs(req.runner!.id, body.data.jobs, req.log);
    }
    return reply.send({ ok: true, name: req.runner!.name });
  });

  app.post('/jobs/claim', async (req, reply) => {
    // Deaktivierter Runner: keine NEUEN Jobs mehr. Kein Fehler, damit der Runner
    // ruhig weiterpollt (und online bleibt) — laufende Jobs meldet er normal zu Ende.
    if (req.runner!.disabledAt !== null) return reply.send({ job: null });
    // Kanal-Importe zuerst (sie erzeugen die eigentlichen Video-Jobs)
    const channelImport = await claimNextChannelImport(req.runner!.id);
    if (channelImport) {
      // yt-dlp-Cookies nur an authentifizierte Runner und nur für yt-dlp-Jobs.
      const { ytdlpCookiesTxt, shortMaxSeconds } = await getSettings();
      return reply.send({
        job: {
          id: channelImport.id,
          type: 'channel-import',
          ytdlpCookies: ytdlpCookiesTxt || null,
          sourceUrl: channelImport.sourceUrl,
          maxVideos: channelImport.maxVideos,
          // 'videos' | 'shorts' | 'all' — bei YouTube greift der Runner den
          // passenden Kanal-Reiter ab, sonst entscheidet die Dauer. Die Grenze
          // muss dieselbe sein wie bei der Shorts-Erkennung nach dem Download,
          // sonst landet ein gefiltertes Video hinterher in der anderen Rubrik.
          contentKind: channelImport.contentKind,
          shortMaxSeconds,
          // Sync: nur Videos ab diesem Datum (Unix-ms) listen; null = alle
          syncSince: channelImport.syncSince,
          // Sync-Lauf in bestehenden Kanal → leere Liste ist normal (kein Fehler)
          isSync: channelImport.targetChannelId != null,
          // Backfill: ab dieser 1-basierten Listenposition weiterlisten
          backfillStart: channelImport.backfillStart,
          attempt: channelImport.attempts + 1,
        },
      });
    }
    const capabilities = (claimSchema.parse(req.body ?? undefined)?.capabilities ?? []).filter(
      (c): c is RunnerCapability => c === 'storyboard',
    );
    const claimed = await claimNextJob(req.runner!.id, capabilities);
    if (!claimed) return reply.send({ job: null });
    const settings = await getSettings();
    const transcodeConfig: TranscodeConfig = {
      crf: settings.transcodeCrf,
      preset: settings.transcodePreset,
      ladder: settings.transcodeLadder,
      segmentSeconds: settings.transcodeSegmentSeconds,
      audioBitrateKbps: settings.transcodeAudioBitrateKbps,
      allowStreamCopy: settings.transcodeAllowStreamCopy,
      shortMaxSeconds: settings.shortMaxSeconds,
    };
    return reply.send({
      job: {
        id: claimed.job.id,
        videoId: claimed.video.id,
        type: claimed.job.type,
        sourceUrl: claimed.job.sourceUrl,
        captionLang: claimed.job.captionLang,
        attempt: claimed.job.attempts + 1,
        originalFilename: path.posix.basename(claimed.video.originalPath ?? 'original.mp4'),
        editSpec: parseEditSpec(claimed.job.editSpec),
        transcodeConfig,
        // Nur Importe brauchen yt-dlp — bei allen anderen Job-Typen entfällt es.
        ytdlpCookies: claimed.job.type === 'import' ? settings.ytdlpCookiesTxt || null : null,
        // Spracherkennung des KI-Servers (Admin → Einstellungen) — nur für
        // Untertitel-Jobs; null = der Runner nimmt sein eigenes Whisper.
        asr: claimed.job.type === 'caption' ? await asrConfigForRunner() : null,
      },
    });
  });

  // ── Kanal-Import: Runner liefert Metadaten + Video-URLs ─────────────
  const channelImportCompleteSchema = z.object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    avatarUrl: z.url().optional(),
    bannerUrl: z.url().optional(),
    // Obergrenze pro Lauf (unbegrenzte Importe/Syncs holen den Rest über den
    // Dedup späterer Läufe nach — neue Videos stehen immer oben in der Liste).
    videoUrls: z.array(z.url()).max(5000),
  });

  app.post('/channel-imports/:id/complete', async (req, reply) => {
    const { id } = req.params as { id: string };
    const meta = channelImportCompleteSchema.parse(req.body);
    const result = await completeChannelImport(req.runner!.id, id, meta);
    return reply.send(result);
  });

  app.post('/channel-imports/:id/fail', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = failSchema.parse(req.body);
    await failChannelImport(req.runner!.id, id, body.error);
    return reply.send({ ok: true });
  });

  // Original-Datei zum Runner streamen. Bei Clip-Jobs gehört der Job zum
  // NEUEN Short (noch ohne Original) — ausgeliefert wird die Quelle des Clips.
  app.get('/jobs/:id/original', async (req, reply) => {
    const { id } = req.params as { id: string };
    let video = await getOwnJobVideo(req.runner!.id, id);
    const sourceId = (await getOwnJobEditSpec(req.runner!.id, id))?.sourceVideoId;
    if (sourceId) {
      const source = await findVideoById(sourceId);
      if (!source) throw new ApiError(404, 'NOT_FOUND', 'Quellvideo existiert nicht mehr.');
      video = source;
    }
    if (!video.originalPath) throw new ApiError(404, 'NOT_FOUND', 'Keine Originaldatei.');
    const absPath = path.join(env.MEDIA_DIR, video.originalPath);
    if (!existsSync(absPath)) throw new ApiError(404, 'NOT_FOUND', 'Datei fehlt auf dem Server.');
    reply.header('content-type', 'application/octet-stream');
    return reply.send(createReadStream(absPath));
  });

  // Ergebnis-Dateien (HLS-Segmente, Playlists, Thumbnails) entgegennehmen
  app.post('/jobs/:id/files', async (req, reply) => {
    const { id } = req.params as { id: string };
    const relPath = (req.query as { path?: string }).path ?? '';
    if (!RESULT_PATH_PATTERN.test(relPath) || relPath.includes('..')) {
      throw new ApiError(400, 'INVALID_PATH', 'Unzulässiger Zielpfad.');
    }
    const video = await getOwnJobVideo(req.runner!.id, id);

    const absPath = path.join(env.MEDIA_DIR, 'videos', video.id, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await pipeline(req.raw, createWriteStream(absPath));
    return reply.send({ ok: true });
  });

  app.post('/jobs/:id/progress', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { progress } = progressSchema.parse(req.body);
    await reportProgress(req.runner!.id, id, progress);
    return reply.send({ ok: true });
  });

  // Runner spiegelt seine Job-Konsolenausgabe hierher (Transcoding-Log pro Video).
  // Best effort: Fehler beim Loggen dürfen den Job nie beeinflussen → immer ok.
  app.post('/jobs/:id/log', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { lines } = logSchema.parse(req.body);
    await appendJobLog(req.runner!.id, id, lines).catch(() => {});
    return reply.send({ ok: true });
  });

  // Fehlende Auto-Untertitel nachrüsten: der nächste Schub, sobald keiner mehr offen ist
  const continueCaptions = () =>
    void import('../services/captionBackfill.js')
      .then((m) => m.continueCaptionBackfill())
      .catch(() => {});

  app.post('/jobs/:id/complete', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = completeSchema.parse(req.body);
    await completeJob(req.runner!.id, id, body);
    // Nachrüstung der Vorschaubilder am Laufen halten (jeweils ein kleiner Schub)
    void import('../services/storyboards.js')
      .then((m) => m.continueStoryboardBackfill())
      .catch(() => {});
    continueCaptions();
    return reply.send({ ok: true });
  });

  app.post('/jobs/:id/fail', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = failSchema.parse(req.body);
    await failJob(req.runner!.id, id, body.error);
    continueCaptions();
    return reply.send({ ok: true });
  });
};

export default runnerRoutes;
