import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { env } from '../env.js';

declare module 'fastify' {
  interface FastifyInstance {
    redis: Redis;
  }
}

export default fp(
  async (app) => {
    const redis = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 500, 5000),
    });

    redis.on('error', (err) => app.log.warn({ err: err.message }, 'Redis-Verbindungsfehler'));

    await redis.connect().catch(() => {
      app.log.warn('Redis beim Start nicht erreichbar — healthz meldet redis:false');
    });

    app.decorate('redis', redis);
    app.addHook('onClose', async () => {
      await redis.quit().catch(() => redis.disconnect());
    });
  },
  { name: 'redis' },
);
