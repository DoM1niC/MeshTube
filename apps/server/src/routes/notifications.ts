import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  deleteAllNotifications,
  deleteNotification,
  listNotifications,
  markAllRead,
  unreadCount,
} from '../services/notifications.js';

const notificationRoutes: FastifyPluginAsync = async (app) => {
  // Liste (neueste zuerst, Cursor = createdAt des letzten Eintrags)
  app.get('/notifications', { preHandler: app.requireAuth }, async (req, reply) => {
    const query = z
      .object({
        cursor: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      })
      .parse(req.query);
    const { items, nextCursor } = await listNotifications(req.user!, query);
    return reply.send({ items, nextCursor, unread: await unreadCount(req.user!) });
  });

  app.get('/notifications/unread-count', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send({ unread: await unreadCount(req.user!) });
  });

  app.post('/notifications/read-all', { preHandler: app.requireAuth }, async (req, reply) => {
    await markAllRead(req.user!);
    return reply.send({ ok: true });
  });

  // Alle löschen — vor der :id-Route registrieren
  app.delete('/notifications', { preHandler: app.requireAuth }, async (req, reply) => {
    await deleteAllNotifications(req.user!);
    return reply.send({ ok: true });
  });

  // Einzelne Benachrichtigung löschen
  app.delete('/notifications/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteNotification(req.user!, id);
    return reply.send({ ok: true });
  });
};

export default notificationRoutes;
