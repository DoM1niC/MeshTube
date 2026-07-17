import cors from '@fastify/cors';
import Fastify, { type FastifyError } from 'fastify';
import { isDev } from './env.js';
import redisPlugin from './plugins/redis.js';
import healthzRoutes from './routes/healthz.js';

export async function buildApp() {
  const app = Fastify({
    logger: isDev
      ? {
          level: 'debug',
          transport: {
            target: 'pino-pretty',
            options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
          },
        }
      : { level: 'info' },
  });

  await app.register(cors, { origin: true, credentials: true });
  await app.register(redisPlugin);

  app.setErrorHandler((err: FastifyError, req, reply) => {
    req.log.error({ err }, 'Unbehandelter Fehler');
    const statusCode = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    reply.code(statusCode).send({
      error: {
        code: typeof err.code === 'string' ? err.code : 'INTERNAL_ERROR',
        message: statusCode >= 500 ? 'Interner Serverfehler' : err.message,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} existiert nicht` },
    });
  });

  await app.register(healthzRoutes, { prefix: '/api/v1' });

  return app;
}
