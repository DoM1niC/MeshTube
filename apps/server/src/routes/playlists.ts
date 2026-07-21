import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  addToWatchLater,
  addVideoToPlaylist,
  createPlaylist,
  deletePlaylist,
  getPlaylistForViewer,
  getWatchLater,
  listMyPlaylists,
  removeFromWatchLater,
  removeVideoFromPlaylist,
  updatePlaylist,
} from '../services/playlists.js';

const playlistBodySchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  visibility: z.enum(['public', 'unlisted', 'private']).optional(),
});

const playlistRoutes: FastifyPluginAsync = async (app) => {
  app.post('/playlists', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = playlistBodySchema.parse(req.body);
    return reply.code(201).send(await createPlaylist(req.user!, body));
  });

  app.get('/playlists/mine', { preHandler: app.requireAuth }, async (req, reply) => {
    const { videoId } = z.object({ videoId: z.string().optional() }).parse(req.query);
    return reply.send(await listMyPlaylists(req.user!, videoId));
  });

  // „Später ansehen" — eigene, automatisch angelegte Liste (max. 1/Nutzer).
  // Statische Pfade schlagen in Fastify die parametrische :id-Route.
  app.get('/playlists/watch-later', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send({ items: await getWatchLater(req.user!) });
  });

  app.post('/playlists/watch-later/videos', { preHandler: app.requireAuth }, async (req, reply) => {
    const { videoId, kind } = z
      .object({ videoId: z.string().min(1), kind: z.enum(['local', 'remote']).optional() })
      .parse(req.body);
    await addToWatchLater(req.user!, videoId, kind);
    return reply.send({ ok: true });
  });

  app.delete(
    '/playlists/watch-later/videos/:videoId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { videoId } = req.params as { videoId: string };
      await removeFromWatchLater(req.user!, videoId);
      return reply.send({ ok: true });
    },
  );

  app.get('/playlists/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send(await getPlaylistForViewer(id, req.user));
  });

  app.patch('/playlists/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = playlistBodySchema.partial().parse(req.body);
    return reply.send(await updatePlaylist(req.user!, id, patch));
  });

  app.delete('/playlists/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deletePlaylist(req.user!, id);
    return reply.send({ ok: true });
  });

  app.post('/playlists/:id/videos', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { videoId, kind } = z
      .object({ videoId: z.string().min(1), kind: z.enum(['local', 'remote']).optional() })
      .parse(req.body);
    await addVideoToPlaylist(req.user!, id, videoId, kind);
    return reply.send({ ok: true });
  });

  app.delete(
    '/playlists/:id/videos/:videoId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, videoId } = req.params as { id: string; videoId: string };
      await removeVideoFromPlaylist(req.user!, id, videoId);
      return reply.send({ ok: true });
    },
  );
};

export default playlistRoutes;
