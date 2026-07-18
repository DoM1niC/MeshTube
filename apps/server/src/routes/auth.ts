import type { FastifyPluginAsync } from 'fastify';
import { loginRequestSchema, registerRequestSchema } from '@meshtube/shared';
import { isTest } from '../env.js';
import { destroySessionCookie, SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import {
  assertLoginAllowed,
  clearLoginFailures,
  recordLoginFailure,
} from '../services/loginThrottle.js';
import { createSession } from '../services/sessions.js';
import { createLocalUser, toPublicUser, verifyLocalLogin } from '../services/users.js';

const authRoutes: FastifyPluginAsync = async (app) => {
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  app.post('/auth/register', rateLimit(5), async (req, reply) => {
    const body = registerRequestSchema.parse(req.body);
    const user = await createLocalUser({
      email: body.email,
      password: body.password,
      displayName: body.displayName,
      username: body.username,
    });
    const token = await createSession(user.id, req.headers['user-agent']);
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
    // App-Clients (WebView) bekommen den Token für Bearer-Auth zurück
    if (body.returnToken) {
      return reply.code(201).send({ user: toPublicUser(user), sessionToken: token });
    }
    return reply.code(201).send(toPublicUser(user));
  });

  app.post('/auth/login', rateLimit(10), async (req, reply) => {
    const body = loginRequestSchema.parse(req.body);
    // Konto-basierter Brute-Force-Schutz (ergänzt das IP-Rate-Limit)
    await assertLoginAllowed(app.redis, body.identifier);
    let user: Awaited<ReturnType<typeof verifyLocalLogin>>;
    try {
      user = await verifyLocalLogin(body.identifier, body.password);
    } catch (err) {
      await recordLoginFailure(app.redis, body.identifier);
      throw err;
    }
    await clearLoginFailures(app.redis, body.identifier);
    const token = await createSession(user.id, req.headers['user-agent']);
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
    if (body.returnToken) {
      return reply.send({ user: toPublicUser(user), sessionToken: token });
    }
    return reply.send(toPublicUser(user));
  });

  app.post('/auth/logout', async (req, reply) => {
    await destroySessionCookie(req, reply);
    return reply.send({ ok: true });
  });

  app.get('/auth/me', async (req, reply) => {
    if (!req.user) {
      return reply
        .code(401)
        .send({ error: { code: 'UNAUTHORIZED', message: 'Nicht angemeldet.' } });
    }
    return reply.send(toPublicUser(req.user));
  });
};

export default authRoutes;
