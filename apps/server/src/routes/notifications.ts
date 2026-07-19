import type { FastifyPluginAsync } from 'fastify';
import { notificationPrefsPatchSchema } from '@meshtube/shared';
import { z } from 'zod';
import {
  deleteAllNotifications,
  deleteNotification,
  getNotificationPrefs,
  listNotifications,
  markAllRead,
  markRead,
  unreadCount,
  updateNotificationPrefs,
} from '../services/notifications.js';
import { sendDismissToUser } from '../services/push.js';

const notificationRoutes: FastifyPluginAsync = async (app) => {
  // Benachrichtigungs-Einstellungen (Gruppen-Toggles; wirken auf In-App + Push)
  app.get('/notifications/prefs', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await getNotificationPrefs(req.user!));
  });

  app.patch('/notifications/prefs', { preHandler: app.requireAuth }, async (req, reply) => {
    const patch = notificationPrefsPatchSchema.parse(req.body);
    return reply.send(await updateNotificationPrefs(req.user!, patch));
  });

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

  // Gelesen/Gelöscht spiegelt sich auf den Geräten: die zugehörigen System-
  // Notifications (UnifiedPush/FCM/WebPush) werden per Dismiss-Push geschlossen —
  // was in der Glocke abgehakt ist, soll auf dem Handy nicht liegen bleiben.
  app.post('/notifications/read-all', { preHandler: app.requireAuth }, async (req, reply) => {
    await markAllRead(req.user!);
    void sendDismissToUser(req.user!.id, { all: true }).catch(() => {});
    return reply.send({ ok: true });
  });

  // Einzeln als gelesen markieren („Gelesen"-Button in der Push-Notification)
  app.post('/notifications/:id/read', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await markRead(req.user!, id);
    void sendDismissToUser(req.user!.id, { notificationId: id }).catch(() => {});
    return reply.send({ ok: true });
  });

  // Alle löschen — vor der :id-Route registrieren
  app.delete('/notifications', { preHandler: app.requireAuth }, async (req, reply) => {
    await deleteAllNotifications(req.user!);
    void sendDismissToUser(req.user!.id, { all: true }).catch(() => {});
    return reply.send({ ok: true });
  });

  // Einzelne Benachrichtigung löschen
  app.delete('/notifications/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteNotification(req.user!, id);
    void sendDismissToUser(req.user!.id, { notificationId: id }).catch(() => {});
    return reply.send({ ok: true });
  });
};

export default notificationRoutes;
