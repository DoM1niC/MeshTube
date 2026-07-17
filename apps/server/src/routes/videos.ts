import type { FastifyPluginAsync } from 'fastify';
import { createVideoSchema, updateVideoSchema } from '@meshtube/shared';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { mediaUrl } from '../services/media.js';
import {
  createImportDraft,
  createVideoDraft,
  deleteVideo,
  getVideoForViewer,
  listMyVideos,
  setVideoThumbnail,
  suggestTags,
  toPublicVideo,
  updateVideo,
} from '../services/videos.js';

const videoRoutes: FastifyPluginAsync = async (app) => {
  // Autocomplete für Tags (global, nach Nutzungshäufigkeit)
  app.get('/tags/suggest', async (req, reply) => {
    const { q } = z.object({ q: z.string().trim().min(1).max(30) }).parse(req.query);
    return reply.send(await suggestTags(q));
  });

  app.post('/videos', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = createVideoSchema.parse(req.body);
    const video = await createVideoDraft(req.user!, body);
    return reply.code(201).send({
      ...(await toPublicVideo(video)),
      uploadEndpoint: '/api/v1/upload',
    });
  });

  // Import von externen Plattformen (YouTube, TikTok, Instagram, …) via yt-dlp im Runner
  app.post('/videos/import', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = z
      .object({
        channelId: z.string().min(1),
        url: z.url().refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
          message: 'Nur http(s)-URLs',
        }),
      })
      .parse(req.body);
    const video = await createImportDraft(req.user!, body.channelId, body.url);
    return reply.code(201).send(await toPublicVideo(video));
  });

  // Studio: eigene Videos, alle Status — vor /videos/:id registrieren!
  app.get('/videos/mine', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await listMyVideos(req.user!));
  });

  app.get('/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send(await getVideoForViewer(id, req.user));
  });

  app.patch('/videos/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = updateVideoSchema.parse(req.body);
    return reply.send(await updateVideo(req.user!, id, patch));
  });

  app.delete('/videos/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteVideo(req.user!, id);
    return reply.send({ ok: true });
  });

  app.post('/videos/:id/thumbnail', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!Buffer.isBuffer(req.body)) {
      throw new ApiError(400, 'INVALID_IMAGE', 'Bilddaten als image/* Body senden.');
    }
    const relPath = await setVideoThumbnail(req.user!, id, req.body);
    return reply.send({ url: mediaUrl(relPath) });
  });
};

export default videoRoutes;
