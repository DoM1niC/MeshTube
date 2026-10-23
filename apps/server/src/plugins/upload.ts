import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { FileStore } from '@tus/file-store';
import { Server as TusServer } from '@tus/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { env } from '../env.js';
import { ApiError, errorBody } from '../lib/errors.js';
import { assertChannelEditor, findChannelById } from '../services/channels.js';
import { assertQuotaAllows } from '../services/quota.js';
import { getSettings } from '../services/settings.js';
import { createTranscodeJob, TMP_UPLOAD_SUBDIR } from '../services/transcodeJobs.js';
import { findVideoById, markUploadComplete } from '../services/videos.js';

import type { MsgParams } from '../lib/i18n.js';
function extension(filename: string | undefined): string {
  return filename?.split('.').pop()?.toLowerCase() ?? '';
}

// 'Upload-Metadata'-Header parsen: "key base64,key2 base64"
function parseTusMetadata(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of header?.split(',') ?? []) {
    const [key, value] = pair.trim().split(' ');
    if (key && value) result[key] = Buffer.from(value, 'base64').toString('utf8');
  }
  return result;
}

export default fp(
  async (app) => {
    const tmpDir = path.join(env.MEDIA_DIR, TMP_UPLOAD_SUBDIR);
    await mkdir(tmpDir, { recursive: true });

    const tus = new TusServer({
      path: '/api/v1/upload',
      datastore: new FileStore({ directory: tmpDir }),
      // Relative Location-Header, damit Uploads hinter Proxys (Vite-Dev,
      // SvelteKit-SSR-Proxy, später Caddy) auf demselben Origin bleiben
      relativeLocation: true,

      async onUploadFinish(_req, upload) {
        const videoId = upload.metadata?.videoId as string;
        const ext = extension(upload.metadata?.filename ?? undefined);
        const destDir = path.join(env.MEDIA_DIR, 'videos', videoId);
        await mkdir(destDir, { recursive: true });
        await rename(path.join(tmpDir, upload.id), path.join(destDir, `original.${ext}`));
        await rm(path.join(tmpDir, `${upload.id}.json`), { force: true });

        const relPath = path.posix.join('videos', videoId, `original.${ext}`);
        await markUploadComplete(videoId, relPath, upload.size ?? null);
        // Job in die DB-Warteschlange — Runner claimen ihn über die Runner-API
        await createTranscodeJob(videoId);
        app.log.info({ videoId }, 'Upload abgeschlossen — Transcode-Job eingereiht');
        return {};
      },
    });

    // tus verwaltet den Body selbst — Fastify darf ihn nicht parsen
    app.addContentTypeParser('application/offset+octet-stream', (_req, _payload, done) =>
      done(null),
    );

    // Validierung VOR der Übergabe an tus (tus v2 reicht req-Dekorationen
    // nicht in die Hooks durch, deshalb passiert Auth/Prüfung hier).
    async function validateCreation(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
      const fail = (code: number, errCode: string, message: string, params?: MsgParams) => {
        void reply.code(code).send(errorBody(req, errCode, message, params));
        return false;
      };

      const meta = parseTusMetadata(req.headers['upload-metadata'] as string | undefined);
      if (!meta.videoId) {
        return fail(400, 'MISSING_VIDEO_ID', 'videoId fehlt in den Upload-Metadaten.');
      }
      const video = await findVideoById(meta.videoId);
      if (!video) return fail(404, 'NOT_FOUND', 'Video-Entwurf nicht gefunden.');
      // Dieselbe Regel wie beim Anlegen des Entwurfs (createVideoDraft):
      // Inhaber, Bearbeiter oder Admin. Vorher ließ der Upload nur Inhaber und
      // Admin durch — ein Bearbeiter durfte den Entwurf anlegen, scheiterte
      // dann aber an der Datei.
      let channel: Awaited<ReturnType<typeof assertChannelEditor>>;
      try {
        channel = await assertChannelEditor(await findChannelById(video.channelId), req.user!);
      } catch (err) {
        if (err instanceof ApiError)
          return fail(err.statusCode, err.code, err.template, err.params);
        throw err;
      }
      if (video.status !== 'uploading') {
        return fail(409, 'ALREADY_UPLOADED', 'Für dieses Video existiert bereits eine Datei.');
      }
      const settings = await getSettings();
      if (!settings.uploadFormats.includes(extension(meta.filename) as never)) {
        return fail(415, 'UNSUPPORTED_FORMAT', 'Erlaubte Formate: {formats}.', {
          formats: settings.uploadFormats.join(', '),
        });
      }
      const uploadLength = Number(req.headers['upload-length'] ?? 0);
      if (uploadLength > settings.maxUploadMb * 1024 * 1024) {
        return fail(413, 'FILE_TOO_LARGE', 'Maximale Dateigröße: {max} MB.', {
          max: settings.maxUploadMb,
        });
      }
      // Speicherkontingent des Kanal-INHABERS (nicht des Uploaders — Bearbeiter
      // laden auf dessen Konto hoch)
      try {
        await assertQuotaAllows(channel.userId, uploadLength);
      } catch (err) {
        if (err instanceof ApiError)
          return fail(err.statusCode, err.code, err.template, err.params);
        throw err;
      }
      return true;
    }

    const handler = async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.user) {
        return reply.code(401).send(errorBody(req, 'UNAUTHORIZED', 'Anmeldung erforderlich.'));
      }
      if (req.method === 'POST' && !(await validateCreation(req, reply))) return;
      reply.hijack();
      void tus.handle(req.raw, reply.raw);
    };
    app.all('/api/v1/upload', handler);
    app.all('/api/v1/upload/*', handler);
  },
  { name: 'upload', dependencies: ['auth', 'queue'] },
);
