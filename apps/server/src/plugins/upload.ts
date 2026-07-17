import type http from 'node:http';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { FileStore } from '@tus/file-store';
import { Server as TusServer } from '@tus/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { env } from '../env.js';
import { findChannelById } from '../services/channels.js';
import { getSettings } from '../services/settings.js';
import type { DbUser } from '../services/users.js';
import { findVideoById, markUploadComplete } from '../services/videos.js';

const ALLOWED_EXTENSIONS = new Set(['mp4', 'mkv', 'webm', 'mov']);

type RawWithUser = http.IncomingMessage & { user?: DbUser | null };

function extension(filename: string | undefined): string {
  return filename?.split('.').pop()?.toLowerCase() ?? '';
}

export default fp(
  async (app) => {
    const tmpDir = path.join(env.MEDIA_DIR, 'tmp-uploads');
    await mkdir(tmpDir, { recursive: true });

    const tus = new TusServer({
      path: '/api/v1/upload',
      datastore: new FileStore({ directory: tmpDir }),

      async onUploadCreate(req, res, upload) {
        const user = (req as RawWithUser).user;
        if (!user) throw { status_code: 401, body: 'Anmeldung erforderlich' };

        const videoId = upload.metadata?.videoId;
        if (!videoId) throw { status_code: 400, body: 'videoId fehlt in den Upload-Metadaten' };
        const video = await findVideoById(videoId);
        if (!video) throw { status_code: 404, body: 'Video-Entwurf nicht gefunden' };
        const channel = await findChannelById(video.channelId);
        if (!channel || (channel.userId !== user.id && user.role !== 'admin')) {
          throw { status_code: 403, body: 'Kein Zugriff auf dieses Video' };
        }
        if (video.status !== 'uploading') {
          throw { status_code: 409, body: 'Für dieses Video existiert bereits eine Datei' };
        }
        const ext = extension(upload.metadata?.filename ?? undefined);
        if (!ALLOWED_EXTENSIONS.has(ext)) {
          throw { status_code: 415, body: 'Erlaubte Formate: mp4, mkv, webm, mov' };
        }
        const settings = await getSettings();
        const maxBytes = settings.maxUploadMb * 1024 * 1024;
        if (upload.size && upload.size > maxBytes) {
          throw { status_code: 413, body: `Maximale Dateigröße: ${settings.maxUploadMb} MB` };
        }
        return res;
      },

      async onUploadFinish(_req, res, upload) {
        const videoId = upload.metadata?.videoId as string;
        const ext = extension(upload.metadata?.filename ?? undefined);
        const destDir = path.join(env.MEDIA_DIR, 'videos', videoId);
        await mkdir(destDir, { recursive: true });
        await rename(path.join(tmpDir, upload.id), path.join(destDir, `original.${ext}`));
        await rm(path.join(tmpDir, `${upload.id}.json`), { force: true });

        const relPath = path.posix.join('videos', videoId, `original.${ext}`);
        await markUploadComplete(videoId, relPath);
        // Transcoding-Job (Worker kommt in Phase 3 — Job wartet in der Queue)
        if (app.queues) {
          await app.queues.transcode
            .add('transcode', { videoId })
            .catch((err) => app.log.warn({ err }, 'Transcode-Job konnte nicht eingereiht werden'));
        }
        app.log.info({ videoId }, 'Upload abgeschlossen — Video steht auf queued');
        return res;
      },
    });

    // tus verwaltet den Body selbst — Fastify darf ihn nicht parsen
    app.addContentTypeParser('application/offset+octet-stream', (_req, _payload, done) =>
      done(null),
    );

    const handler = (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.user) {
        return reply
          .code(401)
          .send({ error: { code: 'UNAUTHORIZED', message: 'Anmeldung erforderlich.' } });
      }
      (req.raw as RawWithUser).user = req.user;
      reply.hijack();
      void tus.handle(req.raw, reply.raw);
    };
    app.all('/api/v1/upload', handler);
    app.all('/api/v1/upload/*', handler);
  },
  { name: 'upload', dependencies: ['auth', 'queue'] },
);
