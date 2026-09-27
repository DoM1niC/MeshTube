import type { FastifyPluginAsync } from 'fastify';
import { pushSubscriptionSchema } from '@meshtube/shared';
import { z } from 'zod';
import {
  ensureVapidKeys,
  hasPushSubscription,
  registerPushSubscription,
  removePushSubscription,
} from '../services/push.js';

import { errorBody } from '../lib/errors.js';
const pushRoutes: FastifyPluginAsync = async (app) => {
  // Öffentlicher VAPID-Key für PushManager.subscribe() im Browser
  app.get('/push/vapid-public-key', async (_req, reply) => {
    const { publicKey } = await ensureVapidKeys();
    return reply.send({ publicKey });
  });

  app.post('/push/subscriptions', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = pushSubscriptionSchema.parse(req.body);
    // unifiedpush/webpush sind URLs (der Server POSTet dorthin) — URL-Pflicht
    // erzwingen; nur FCM-Tokens sind opake Strings.
    if (body.kind !== 'fcm' && !/^https?:\/\//.test(body.endpoint)) {
      return reply
        .code(400)
        .send(errorBody(req, 'INVALID_ENDPOINT', 'Endpoint muss eine URL sein.'));
    }
    await registerPushSubscription(req.user!, body.kind, body.endpoint, body.keys);
    return reply.code(201).send({ ok: true });
  });

  // Status für den Settings-Toggle: ist DIESER Endpoint (Gerät) registriert?
  app.get('/push/subscriptions/status', { preHandler: app.requireAuth }, async (req, reply) => {
    const { endpoint } = z.object({ endpoint: z.string().min(1).max(1000) }).parse(req.query);
    return reply.send({ active: await hasPushSubscription(req.user!, endpoint) });
  });

  app.delete('/push/subscriptions', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = pushSubscriptionSchema.pick({ endpoint: true }).parse(req.body);
    await removePushSubscription(req.user!, body.endpoint);
    return reply.send({ ok: true });
  });
};

export default pushRoutes;
