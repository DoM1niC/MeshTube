// Anmeldung zwischen nativer App und Browser übergeben — Ablauf und Sicherheit
// der Einmal-Codes stehen in services/handoffCodes.ts.
//
//   POST /auth/app/exchange      OIDC-Code (aus meshtube://auth/callback?code=)
//                                + PKCE-Verifier der App → Session für die App
//   POST /auth/web-session       App (Session) → Link, der den Browser anmeldet
//   GET  /auth/web-session/:code Browser: Code einlösen, Cookie setzen, weiter
//
// /auth/web-session nennt KEINE apiScopes: API-Token sind dort per Default-Deny
// gesperrt (plugins/auth.ts). Sonst machte ein Token mit beliebig schmalem
// Scope aus sich selbst eine volle Browser-Sitzung.
import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { env, isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import {
  consumeHandoffCode,
  createHandoffCode,
  HANDOFF_CODE_TTL_MS,
  PKCE_VERIFIER_PATTERN,
  verifierMatchesChallenge,
} from '../services/handoffCodes.js';
import { createSession, deleteSession } from '../services/sessions.js';
import { toPublicUser, withRememberedLocale } from '../services/users.js';
import { safeNextPath } from './oidc.js';

const handoffRoutes: FastifyPluginAsync = async (app) => {
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // ── OIDC → native App ───────────────────────────────────────────────
  app.post('/auth/app/exchange', rateLimit(10), async (req, reply) => {
    const body = z
      .object({
        code: z.string().min(20).max(200),
        verifier: z.string().regex(PKCE_VERIFIER_PATTERN),
      })
      .parse(req.body);
    // Verbraucht den Code in jedem Fall — auch bei falschem Verifier
    const consumed = await consumeHandoffCode(body.code, 'app-login');
    if (!consumed) {
      throw new ApiError(400, 'INVALID_CODE', 'Dieser Code ist ungültig oder abgelaufen.');
    }
    if (!consumed.challenge || !verifierMatchesChallenge(body.verifier, consumed.challenge)) {
      throw new ApiError(400, 'INVALID_VERIFIER', 'Der Verifier passt nicht zu diesem Code.');
    }
    const user = await db.select().from(users).where(eq(users.id, consumed.userId)).get();
    // Zwischen Anmeldung im Browser und Austausch gesperrt → keine Session
    if (!user || user.bannedAt !== null) {
      throw new ApiError(403, 'BANNED', 'Dieses Konto ist gesperrt.');
    }
    // Wie beim Login: Sprache der App merken (Push-Nachrichten, Mails)
    const signedIn = await withRememberedLocale(user, req);
    const sessionToken = await createSession(user.id, req.headers['user-agent']);
    return reply.send({ user: toPublicUser(signedIn), sessionToken });
  });

  // ── native App → Browser (Studio, Verwaltung) ───────────────────────
  app.post('/auth/web-session', { preHandler: app.requireAuth, ...rateLimit(10) }, async (req) => {
    const body = z.object({ next: z.string().max(300).optional() }).parse(req.body ?? {});
    let next: string | null = null;
    if (body.next !== undefined) {
      next = safeNextPath(body.next);
      if (!next) {
        throw new ApiError(400, 'INVALID_NEXT', 'Als Ziel sind nur eigene relative Pfade erlaubt.');
      }
    }
    const code = await createHandoffCode(req.user!.id, 'web-session');
    const url = new URL(`/api/v1/auth/web-session/${code}`, env.PUBLIC_BASE_URL);
    if (next) url.searchParams.set('next', next);
    return { url: url.href, expiresIn: Math.round(HANDOFF_CODE_TTL_MS / 1000) };
  });

  // Ein solcher Link meldet JEDEN Browser an, der ihn öffnet — auch einen, dem
  // jemand seinen eigenen Link untergeschoben hat. Die kurze Laufzeit (60 s)
  // und das einmalige Einlösen halten dieses Fenster klein.
  app.get('/auth/web-session/:code', rateLimit(20), async (req, reply) => {
    const { code } = z.object({ code: z.string().max(200) }).parse(req.params);
    const query = z.object({ next: z.string().optional() }).safeParse(req.query);
    const next = (query.success ? safeNextPath(query.data.next) : null) ?? '/';
    // Mit Ziel zurück zur Anmeldeseite: Wer sich dort von Hand anmeldet, landet
    // trotzdem im Studio (die Anmeldeseite kennt ?next=)
    const fail = (error: string) => {
      const target = new URLSearchParams({ error });
      if (next !== '/') target.set('next', next);
      return reply.redirect(`/login?${target}`);
    };

    const consumed = await consumeHandoffCode(code, 'web-session');
    if (!consumed) return fail('web_session_expired');
    const user = await db.select().from(users).where(eq(users.id, consumed.userId)).get();
    if (!user || user.bannedAt !== null) return fail('banned');

    // Schon als DIESER Nutzer angemeldet: keine weitere Session anlegen — die
    // App öffnet Studio & Co. immer wieder, jede Öffnung hinterließe sonst
    // eine 30-Tage-Session.
    if (req.user?.id === user.id) return reply.redirect(next);
    // Anderes Konto im Browser: dessen Session wird durch das neue Cookie
    // ohnehin verwaist — also gleich abmelden statt sie 30 Tage liegen zu lassen
    const previous = req.cookies[SESSION_COOKIE];
    if (previous) await deleteSession(previous);

    await withRememberedLocale(user, req);
    const token = await createSession(user.id, req.headers['user-agent']);
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
    return reply.redirect(next);
  });
};

export default handoffRoutes;
