import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { loginRequestSchema, registerRequestSchema } from '@meshtube/shared';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { env, isTest } from '../env.js';
import { destroySessionCookie, SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import { consumeAuthToken, createAuthToken } from '../services/authTokens.js';
import {
  assertLoginAllowed,
  clearLoginFailures,
  recordLoginFailure,
} from '../services/loginThrottle.js';
import { mailEnabled, sendMail } from '../services/mail.js';
import { createSession } from '../services/sessions.js';
import { getSettings } from '../services/settings.js';
import {
  createLocalUser,
  markEmailVerified,
  resetPassword,
  toPublicUser,
  verifyLocalLogin,
} from '../services/users.js';

const authRoutes: FastifyPluginAsync = async (app) => {
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // Bestätigungs-Mail (best effort — ein Mail-Fehler bricht die Registrierung nicht)
  async function sendVerificationMailFor(userId: string, email: string): Promise<void> {
    try {
      const token = await createAuthToken(userId, 'verify-email', 24 * 60 * 60 * 1000);
      const link = `${env.PUBLIC_BASE_URL}/email-bestaetigen?token=${token}`;
      await sendMail({
        to: email,
        subject: 'E-Mail-Adresse bestätigen',
        text:
          `Willkommen bei ${(await getSettings()).instanceName}!\n\nBitte bestätige deine E-Mail-Adresse über diesen Link ` +
          `(24 Stunden gültig):\n\n${link}\n\nFalls du dich nicht registriert hast, ignoriere diese Mail.`,
      });
    } catch (err) {
      app.log.warn({ err }, 'Bestätigungs-Mail fehlgeschlagen');
    }
  }

  app.post('/auth/register', rateLimit(5), async (req, reply) => {
    const body = registerRequestSchema.parse(req.body);
    const user = await createLocalUser({
      email: body.email,
      password: body.password,
      displayName: body.displayName,
      username: body.username,
    });
    // Verifikationspflicht: Bestätigungs-Mail raus; die Session gibt es trotzdem
    // (der Login-BLOCK greift erst bei der nächsten Anmeldung) — so kann der
    // Nutzer die Registrierung abschließen, ohne sofort ausgesperrt zu sein.
    if (user.emailVerifiedAt === null && (await mailEnabled())) {
      await sendVerificationMailFor(user.id, user.email);
    }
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

  // ── Passwort-Reset ──────────────────────────────────────────────────
  // Antwortet IMMER { ok: true } — keine Auskunft, ob die Adresse existiert
  // (User-Enumeration-Schutz). mailAvailable signalisiert dem Frontend nur,
  // ob die Instanz überhaupt Mails verschicken kann.
  app.post('/auth/password-reset/request', rateLimit(3), async (req, reply) => {
    const { email } = z.object({ email: z.email().max(255) }).parse(req.body);
    const available = await mailEnabled();
    if (available) {
      const user = await db
        .select()
        .from(users)
        .where(eq(users.email, email.trim().toLowerCase()))
        .get();
      if (user && user.authProvider === 'local' && user.bannedAt === null) {
        try {
          const token = await createAuthToken(user.id, 'password-reset', 60 * 60 * 1000);
          const link = `${env.PUBLIC_BASE_URL}/passwort-reset?token=${token}`;
          await sendMail({
            to: user.email,
            subject: 'Passwort zurücksetzen',
            text:
              `Du (oder jemand anderes) hast ein neues Passwort für dein Konto bei ` +
              `${(await getSettings()).instanceName} angefordert.\n\n` +
              `Setze es über diesen Link zurück (1 Stunde gültig):\n\n${link}\n\n` +
              `Falls du das nicht warst, ignoriere diese Mail — dein Passwort bleibt unverändert.`,
          });
        } catch (err) {
          app.log.warn({ err }, 'Passwort-Reset-Mail fehlgeschlagen');
        }
      }
    }
    return reply.send({ ok: true, mailAvailable: available });
  });

  app.post('/auth/password-reset/confirm', rateLimit(10), async (req, reply) => {
    const { token, password } = z
      .object({ token: z.string().min(10).max(200), password: z.string().min(8).max(200) })
      .parse(req.body);
    const userId = await consumeAuthToken(token, 'password-reset');
    if (!userId) {
      return reply.code(400).send({
        error: { code: 'INVALID_TOKEN', message: 'Der Link ist ungültig oder abgelaufen.' },
      });
    }
    await resetPassword(userId, password);
    return reply.send({ ok: true });
  });

  // ── E-Mail-Bestätigung ──────────────────────────────────────────────
  app.post('/auth/verify-email', rateLimit(10), async (req, reply) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const userId = await consumeAuthToken(token, 'verify-email');
    if (!userId) {
      return reply.code(400).send({
        error: { code: 'INVALID_TOKEN', message: 'Der Link ist ungültig oder abgelaufen.' },
      });
    }
    await markEmailVerified(userId);
    return reply.send({ ok: true });
  });

  // Bestätigungs-Mail erneut anfordern (immer ok — keine Enumeration)
  app.post('/auth/verify-email/resend', rateLimit(3), async (req, reply) => {
    const { email } = z.object({ email: z.email().max(255) }).parse(req.body);
    const settings = await getSettings();
    if (settings.requireEmailVerification && (await mailEnabled())) {
      const user = await db
        .select()
        .from(users)
        .where(eq(users.email, email.trim().toLowerCase()))
        .get();
      if (user && user.authProvider === 'local' && user.emailVerifiedAt === null) {
        await sendVerificationMailFor(user.id, user.email);
      }
    }
    return reply.send({ ok: true });
  });
};

export default authRoutes;
