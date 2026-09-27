// „Mit dem Smartphone anmelden" für Fernseher — Ablauf und Sicherheit siehe
// services/deviceLogins.ts. Der Fernseher ruft /auth/device + /auth/device/token
// ohne Anmeldung; bestätigen darf nur ein angemeldeter Nutzer (Session, KEIN
// API-Token — die Route nennt keine apiScopes, der Default-Deny greift).
import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { env, isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import {
  decideDeviceLogin,
  DEVICE_LOGIN_POLL_S,
  DEVICE_LOGIN_TTL_MS,
  findPendingDeviceLogin,
  formatUserCode,
  normalizeUserCode,
  pollDeviceLogin,
  startDeviceLogin,
} from '../services/deviceLogins.js';
import { createSession } from '../services/sessions.js';
import { toPublicUser, withRememberedLocale } from '../services/users.js';

const codeParams = z.object({ code: z.string().max(32) });

function parseCode(raw: string): string {
  const code = normalizeUserCode(raw);
  if (!code)
    throw new ApiError(404, 'DEVICE_LOGIN_NOT_FOUND', 'Dieser Code ist ungültig oder abgelaufen.');
  return code;
}

const deviceLoginRoutes: FastifyPluginAsync = async (app) => {
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // Fernseher: neuen Code anfordern
  app.post('/auth/device', rateLimit(10), async (req, reply) => {
    const body = z
      .object({ deviceName: z.string().trim().min(1).max(60).optional() })
      .parse(req.body ?? {});
    const login = await startDeviceLogin(body.deviceName ?? 'Fernseher');
    const userCode = formatUserCode(login.userCode);
    const verificationUrl = `${env.PUBLIC_BASE_URL}/tv`;
    return reply.code(201).send({
      deviceCode: login.deviceCode,
      userCode,
      verificationUrl,
      // Für den QR-Code: Code schon eingetragen, am Handy bleibt ein Tipp
      verificationUrlComplete: `${verificationUrl}?code=${userCode}`,
      expiresIn: Math.round(DEVICE_LOGIN_TTL_MS / 1000),
      interval: DEVICE_LOGIN_POLL_S,
    });
  });

  // Fernseher: nachfragen, ob bestätigt wurde (Takt: interval)
  app.post('/auth/device/token', rateLimit(30), async (req, reply) => {
    const { deviceCode } = z.object({ deviceCode: z.string().min(20).max(200) }).parse(req.body);
    const result = await pollDeviceLogin(deviceCode);
    if (result.status === 'pending') return reply.code(202).send({ status: 'pending' });
    if (result.status === 'denied') {
      throw new ApiError(403, 'DEVICE_LOGIN_DENIED', 'Die Anmeldung wurde abgelehnt.');
    }
    if (result.status === 'expired') {
      throw new ApiError(410, 'DEVICE_LOGIN_EXPIRED', 'Der Code ist abgelaufen.');
    }
    const user = await db.select().from(users).where(eq(users.id, result.userId)).get();
    // Zwischen Bestätigen und Abholen gesperrt → keine Session
    if (!user || user.bannedAt !== null) {
      throw new ApiError(403, 'DEVICE_LOGIN_DENIED', 'Die Anmeldung wurde abgelehnt.');
    }
    const signedIn = await withRememberedLocale(user, req);
    const token = await createSession(user.id, req.headers['user-agent']);
    // Browser auf dem Fernseher: Cookie; App: Bearer-Token aus der Antwort
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
    return reply.send({ user: toPublicUser(signedIn), sessionToken: token });
  });

  // Zweites Gerät: Code prüfen und anzeigen, WELCHES Gerät sich anmelden will
  app.get('/auth/device/:code', { preHandler: app.requireAuth, ...rateLimit(20) }, async (req) => {
    const code = parseCode(codeParams.parse(req.params).code);
    const login = await findPendingDeviceLogin(code);
    if (!login) {
      throw new ApiError(
        404,
        'DEVICE_LOGIN_NOT_FOUND',
        'Dieser Code ist ungültig oder abgelaufen.',
      );
    }
    return {
      userCode: formatUserCode(login.userCode),
      deviceName: login.deviceName,
      expiresAt: login.expiresAt,
    };
  });

  for (const action of ['approve', 'deny'] as const) {
    app.post(
      `/auth/device/:code/${action}`,
      { preHandler: app.requireAuth, ...rateLimit(20) },
      async (req) => {
        const code = parseCode(codeParams.parse(req.params).code);
        const ok = await decideDeviceLogin(code, req.user!.id, action === 'approve');
        if (!ok) {
          throw new ApiError(
            404,
            'DEVICE_LOGIN_NOT_FOUND',
            'Dieser Code ist ungültig oder abgelaufen.',
          );
        }
        return { ok: true };
      },
    );
  }
};

export default deviceLoginRoutes;
