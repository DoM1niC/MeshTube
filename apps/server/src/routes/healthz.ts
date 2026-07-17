import { sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { HealthResponse } from '@meshtube/shared';
import { db } from '../db/index.js';

const healthzRoutes: FastifyPluginAsync = async (app) => {
  app.get('/healthz', async (req, reply) => {
    let dbOk = false;
    try {
      await db.run(sql`select 1`);
      dbOk = true;
    } catch (err) {
      req.log.error({ err }, 'DB-Healthcheck fehlgeschlagen');
    }

    let redisOk = false;
    try {
      redisOk = (await app.redis.ping()) === 'PONG';
    } catch (err) {
      req.log.error({ err }, 'Redis-Healthcheck fehlgeschlagen');
    }

    const body: HealthResponse = {
      status: dbOk && redisOk ? 'ok' : 'degraded',
      db: dbOk,
      redis: redisOk,
    };
    return reply.code(body.status === 'ok' ? 200 : 503).send(body);
  });
};

export default healthzRoutes;
