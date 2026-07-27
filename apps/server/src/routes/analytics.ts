import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { channelAnalytics, instanceAnalytics, videoAnalytics } from '../services/analytics.js';
import { assertChannelEditor, findChannelById } from '../services/channels.js';
import { findVideoById } from '../services/videos.js';

// Auswählbare Zeiträume. Die Bucket-Größe (Tag/Woche/Monat) leitet der Server
// daraus ab — bei „12 Monate" wären 365 Tagespunkte im Diagramm unlesbar.
const rangeSchema = z.object({
  range: z.enum(['7d', '28d', '90d', '12m', 'all']).optional(),
});

// Statistiken für Kanal-Inhaber/Bearbeiter/Admins (aus bereits gesammelten Daten).
const analyticsRoutes: FastifyPluginAsync = async (app) => {
  // Instanzweite Statistiken (nur Admin) — über alle Kanäle
  app.get('/admin/analytics', { preHandler: app.requireAuth }, async (req, reply) => {
    if (req.user!.role !== 'admin') {
      throw new ApiError(403, 'FORBIDDEN', 'Nur für Administratoren.');
    }
    const { range } = rangeSchema.parse(req.query);
    return reply.send(await instanceAnalytics(range));
  });

  app.get('/channels/:id/analytics', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { range } = rangeSchema.parse(req.query);
    await assertChannelEditor(await findChannelById(id), req.user!);
    return reply.send(await channelAnalytics(id, range));
  });

  app.get('/videos/:id/analytics', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { range } = rangeSchema.parse(req.query);
    const video = await findVideoById(id);
    if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
    await assertChannelEditor(await findChannelById(video.channelId), req.user!);
    const stats = await videoAnalytics(id, range);
    if (!stats) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
    return reply.send(stats);
  });
};

export default analyticsRoutes;
