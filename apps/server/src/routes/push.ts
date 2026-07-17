import type { FastifyPluginAsync } from 'fastify';
import { pushSubscriptionSchema } from '@meshtube/shared';
import { registerPushSubscription, removePushSubscription } from '../services/push.js';

const pushRoutes: FastifyPluginAsync = async (app) => {
  app.post('/push/subscriptions', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = pushSubscriptionSchema.parse(req.body);
    await registerPushSubscription(req.user!, body.kind, body.endpoint);
    return reply.code(201).send({ ok: true });
  });

  app.delete('/push/subscriptions', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = pushSubscriptionSchema.pick({ endpoint: true }).parse(req.body);
    await removePushSubscription(req.user!, body.endpoint);
    return reply.send({ ok: true });
  });
};

export default pushRoutes;
