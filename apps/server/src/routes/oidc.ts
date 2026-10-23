import type { FastifyPluginAsync } from 'fastify';
import * as oidcClient from 'openid-client';
import { z } from 'zod';
import { env, isDev } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import {
  getOidcConfig,
  getOidcScopes,
  loginOrCreateOidcUser,
  redirectUri,
} from '../services/oidc.js';
import { createHandoffCode, PKCE_CHALLENGE_PATTERN } from '../services/handoffCodes.js';
import { createSession } from '../services/sessions.js';
import { withRememberedLocale } from '../services/users.js';

const TXN_COOKIE = 'mt_oidc_txn';

/** Rücksprung in die native App (Custom-Scheme, im Manifest der App registriert). */
const APP_CALLBACK = 'meshtube://auth/callback';

/**
 * Wohin nach dem Login (z. B. zurück zur Fernseher-Bestätigung /tv?code=…).
 * Nur eigene, relative Pfade — ein fremdes Ziel machte den Login zum offenen
 * Redirect (`//evil.example` und `/\evil.example` sind für Browser absolut).
 */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  return /^\/(?![/\\])[^\s\\]*$/.test(raw) ? raw : null;
}

const oidcRoutes: FastifyPluginAsync = async (app) => {
  app.get('/auth/oidc/login', async (req, reply) => {
    // App-Flow: ?app=1 → der Callback endet in einem Deep-Link in die App.
    // Mit ?challenge= (PKCE der App, services/handoffCodes.ts) steht dort nur
    // ein Einmal-Code, den allein die App gegen eine Session tauschen kann.
    const query = z
      .object({
        app: z.string().optional(),
        next: z.string().optional(),
        challenge: z.string().regex(PKCE_CHALLENGE_PATTERN).optional(),
      })
      .parse(req.query);
    const isApp = query.app === '1';
    const appChallenge = isApp ? (query.challenge ?? null) : null;
    const next = safeNextPath(query.next);
    const config = await getOidcConfig();
    const verifier = oidcClient.randomPKCECodeVerifier();
    const challenge = await oidcClient.calculatePKCECodeChallenge(verifier);
    const state = oidcClient.randomState();

    const authUrl = oidcClient.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri(),
      scope: (await getOidcScopes(config)).join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });

    reply.setCookie(
      TXN_COOKIE,
      Buffer.from(JSON.stringify({ state, verifier, app: isApp, appChallenge, next })).toString(
        'base64url',
      ),
      {
        path: '/api/v1/auth/oidc',
        httpOnly: true,
        sameSite: 'lax',
        secure: !isDev && env.NODE_ENV !== 'test',
        maxAge: 600,
      },
    );
    return reply.redirect(authUrl.href);
  });

  app.get('/auth/oidc/callback', async (req, reply) => {
    // Fehler landen auf der Anmeldeseite — im App-Flow mit Challenge stattdessen
    // in der App: Der Custom Tab schließt sich, und die App zeigt den Fehler,
    // statt den Nutzer auf einer Web-Anmeldeseite stehen zu lassen, deren
    // Anmeldung nur den Browser, nicht die App anmelden würde.
    let appFlow = false;
    const fail = (code: string) =>
      reply.redirect(
        appFlow
          ? `${APP_CALLBACK}?error=${encodeURIComponent(code)}`
          : `/login?error=${encodeURIComponent(code)}`,
      );

    const txnRaw = req.cookies[TXN_COOKIE];
    reply.clearCookie(TXN_COOKIE, { path: '/api/v1/auth/oidc' });
    if (!txnRaw) return fail('oidc_expired');

    try {
      const txn = JSON.parse(Buffer.from(txnRaw, 'base64url').toString('utf8')) as {
        state: string;
        verifier: string;
        app?: boolean;
        appChallenge?: string | null;
        next?: string | null;
      };
      // Erneut prüfen: Das Cookie ist zwar unser eigenes, aber nicht signiert
      const appChallenge =
        txn.app &&
        typeof txn.appChallenge === 'string' &&
        PKCE_CHALLENGE_PATTERN.test(txn.appChallenge)
          ? txn.appChallenge
          : null;
      appFlow = appChallenge !== null;
      const config = await getOidcConfig();
      const currentUrl = new URL(req.raw.url ?? req.url, env.PUBLIC_BASE_URL);
      const tokens = await oidcClient.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: txn.verifier,
        expectedState: txn.state,
      });
      const claims = tokens.claims();
      const userinfo = await oidcClient.fetchUserInfo(
        config,
        tokens.access_token,
        claims?.sub ?? '',
      );

      const user = await loginOrCreateOidcUser(claims, userinfo, tokens.refresh_token);
      if (appChallenge) {
        // Native App: KEINE Session hier (weder Cookie im Custom Tab noch Token
        // in der URL), nur ein Einmal-Code, den POST /auth/app/exchange mit dem
        // Verifier einlöst. Die Sprache merkt erst der Austausch — er kommt aus
        // der App, deren Oberflächensprache zählt, nicht die des Browsers.
        const code = await createHandoffCode(user.id, 'app-login', { challenge: appChallenge });
        return reply.redirect(`${APP_CALLBACK}?code=${encodeURIComponent(code)}`);
      }
      await withRememberedLocale(user, req);
      const token = await createSession(user.id, req.headers['user-agent']);
      if (txn.app) {
        // ALTLAST für noch installierte Builds der alten Capacitor-App, die
        // ?app=1 ohne challenge schicken: Session-Token direkt im Deep-Link.
        // Unsicher — meshtube:// kann jede App registrieren und den Token so
        // abgreifen. Entfernen, sobald keine alten Builds mehr im Umlauf sind.
        reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
        return reply.redirect(`${APP_CALLBACK}?token=${encodeURIComponent(token)}`);
      }
      reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
      // Erneut prüfen: Das Cookie ist zwar unser eigenes, aber nicht signiert
      return reply.redirect(safeNextPath(txn.next) ?? '/');
    } catch (err) {
      if (err instanceof ApiError) {
        req.log.warn({ err: err.message }, 'OIDC-Callback abgelehnt');
        return fail(err.code.toLowerCase());
      }
      req.log.error({ err }, 'OIDC-Callback fehlgeschlagen');
      return fail('oidc_failed');
    }
  });
};

export default oidcRoutes;
