import type { FastifyPluginAsync } from 'fastify';
import * as oidcClient from 'openid-client';
import { env, isDev } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { SESSION_COOKIE, sessionCookieOptions } from '../plugins/auth.js';
import {
  getOidcConfig,
  getOidcScopes,
  loginOrCreateOidcUser,
  redirectUri,
} from '../services/oidc.js';
import { createSession } from '../services/sessions.js';
import { withRememberedLocale } from '../services/users.js';

const TXN_COOKIE = 'mt_oidc_txn';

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
    // App-Flow: ?app=1 → Callback endet in einem Deep-Link mit Session-Token
    const query = req.query as { app?: string; next?: string };
    const isApp = query.app === '1';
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
      Buffer.from(JSON.stringify({ state, verifier, app: isApp, next })).toString('base64url'),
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
    const fail = (code: string) => reply.redirect(`/login?error=${encodeURIComponent(code)}`);

    const txnRaw = req.cookies[TXN_COOKIE];
    reply.clearCookie(TXN_COOKIE, { path: '/api/v1/auth/oidc' });
    if (!txnRaw) return fail('oidc_expired');

    try {
      const txn = JSON.parse(Buffer.from(txnRaw, 'base64url').toString('utf8')) as {
        state: string;
        verifier: string;
        app?: boolean;
        next?: string | null;
      };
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
      await withRememberedLocale(user, req);
      const token = await createSession(user.id, req.headers['user-agent']);
      reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
      if (txn.app) {
        // zurück in die App (System-Browser → Deep-Link mit Bearer-Token)
        return reply.redirect(`meshtube://auth/callback?token=${encodeURIComponent(token)}`);
      }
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
