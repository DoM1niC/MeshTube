import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Anmeldung zwischen nativer App und Browser übergeben (services/handoffCodes.ts):
//  - OIDC im Custom Tab → meshtube://auth/callback?code=… → POST /auth/app/exchange
//    mit dem PKCE-Verifier der App (kein Session-Token mehr in der Deep-Link-URL)
//  - App → Browser: POST /auth/web-session → Link, der den Browser anmeldet

// Der Identitätsanbieter ist nachgestellt: Die Routen sprechen openid-client,
// hier antworten feste Werte (welcher Nutzer „sich anmeldet", steuert `idp`).
const idp = vi.hoisted(() => ({
  profile: { sub: 'sub-app', email: 'app-oidc@test.de', name: 'App Nutzerin' },
}));
vi.mock('openid-client', () => ({
  allowInsecureRequests: () => {},
  discovery: async () => ({ serverMetadata: () => ({ scopes_supported: ['openid'] }) }),
  randomPKCECodeVerifier: () => 'server-pkce-verifier',
  calculatePKCECodeChallenge: async () => 'server-pkce-challenge',
  randomState: () => 'state-fest',
  buildAuthorizationUrl: () => new URL('https://sso.example.com/auth'),
  authorizationCodeGrant: async () => ({
    access_token: 'access',
    refresh_token: undefined,
    claims: () => ({ sub: idp.profile.sub }),
  }),
  fetchUserInfo: async () => idp.profile,
}));

let app: FastifyInstance;
let localCookie: string;
let localToken: string;

const VERIFIER = 'a'.repeat(20) + '-._~' + 'Z9'.repeat(10); // 44 Zeichen, RFC 7636
const challengeOf = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

/** Kompletter OIDC-Durchlauf im „Custom Tab" — liefert die Antwort des Callbacks. */
async function oidcRoundTrip(query: string) {
  const login = await app.inject({ method: 'GET', url: `/api/v1/auth/oidc/login?${query}` });
  expect(login.statusCode).toBe(302);
  const setCookies = [login.headers['set-cookie']].flat().filter(Boolean) as string[];
  const txn = setCookies.find((c) => c.startsWith('mt_oidc_txn='))!.split(';')[0]!;
  return app.inject({
    method: 'GET',
    url: '/api/v1/auth/oidc/callback?code=idp-code&state=state-fest',
    headers: { cookie: txn },
  });
}

function deepLinkParams(location: unknown): URLSearchParams {
  const url = String(location);
  expect(url.startsWith('meshtube://auth/callback?')).toBe(true);
  return new URLSearchParams(url.slice(url.indexOf('?') + 1));
}

const exchange = (code: string, verifier: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/auth/app/exchange',
    headers,
    payload: { code, verifier },
  });

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'handoff@test.de',
      password: 'passwort123',
      displayName: 'Übergabe',
      returnToken: true,
    },
  });
  localCookie = extractSessionCookie(reg.headers['set-cookie']);
  localToken = reg.json().sessionToken as string;
  const { updateSettings } = await import('../src/services/settings.js');
  await updateSettings({
    authOidcEnabled: true,
    oidcIssuerUrl: 'https://sso.example.com',
    oidcClientId: 'meshtube',
  });
});

afterAll(async () => {
  await app.close();
});

describe('OIDC → native App (Code + PKCE)', () => {
  it('Deep-Link trägt nur einen Code; der Austausch mit Verifier liefert die Session', async () => {
    const callback = await oidcRoundTrip(`app=1&challenge=${challengeOf(VERIFIER)}`);
    expect(callback.statusCode).toBe(302);
    const params = deepLinkParams(callback.headers.location);
    expect(params.get('token')).toBeNull();
    const code = params.get('code')!;
    expect(code.length).toBeGreaterThanOrEqual(43);
    // Keine Session im Custom Tab — die gehört allein der App
    expect(String(callback.headers['set-cookie'] ?? '')).not.toContain('mt_session=');

    const res = await exchange(code, VERIFIER, { 'accept-language': 'en' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { user: { email: string; locale: string }; sessionToken: string };
    expect(body.user.email).toBe('app-oidc@test.de');
    // Sprache gemerkt wie beim Login (Push-Nachrichten, Mails)
    expect(body.user.locale).toBe('en');
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${body.sessionToken}` },
    });
    expect(me.json().email).toBe('app-oidc@test.de');

    // genau einmal einlösbar
    const again = await exchange(code, VERIFIER);
    expect(again.statusCode).toBe(400);
    expect(again.json().error.code).toBe('INVALID_CODE');
  });

  it('falscher Verifier: abgelehnt — und der Code ist danach verbraucht', async () => {
    const callback = await oidcRoundTrip(`app=1&challenge=${challengeOf(VERIFIER)}`);
    const code = deepLinkParams(callback.headers.location).get('code')!;
    const wrong = await exchange(code, 'b'.repeat(43));
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('INVALID_VERIFIER');
    expect((await exchange(code, VERIFIER)).json().error.code).toBe('INVALID_CODE');
  });

  it('abgelaufene, erfundene und zweckfremde Codes taugen nicht', async () => {
    const { createHandoffCode } = await import('../src/services/handoffCodes.js');
    const { users } = await import('../src/db/schema.js');
    const { db } = await import('../src/db/index.js');
    const { eq } = await import('drizzle-orm');
    const user = (await db.select().from(users).where(eq(users.email, 'handoff@test.de')).get())!;
    const old = await createHandoffCode(user.id, 'app-login', {
      challenge: challengeOf(VERIFIER),
      now: Date.now() - 61_000,
    });
    expect((await exchange(old, VERIFIER)).json().error.code).toBe('INVALID_CODE');
    expect((await exchange('x'.repeat(43), VERIFIER)).json().error.code).toBe('INVALID_CODE');
    // Ein Browser-Übergabe-Code ist kein App-Code
    const web = await createHandoffCode(user.id, 'web-session');
    expect((await exchange(web, VERIFIER)).json().error.code).toBe('INVALID_CODE');
    // Verifier außerhalb von RFC 7636 (zu kurz) → Validierungsfehler
    expect((await exchange(old, 'kurz')).statusCode).toBe(400);
  });

  it('gesperrtes Konto: Fehler geht zurück in die App, kein Code', async () => {
    idp.profile = { sub: 'sub-gesperrt', email: 'gesperrt-oidc@test.de', name: 'Gesperrt' };
    const first = await oidcRoundTrip(`app=1&challenge=${challengeOf(VERIFIER)}`);
    const { users } = await import('../src/db/schema.js');
    const { db } = await import('../src/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(users)
      .set({ bannedAt: Date.now() })
      .where(eq(users.email, 'gesperrt-oidc@test.de'));
    // Zwischen Callback und Austausch gesperrt → keine Session
    const code = deepLinkParams(first.headers.location).get('code')!;
    const late = await exchange(code, VERIFIER);
    expect(late.statusCode).toBe(403);
    expect(late.json().error.code).toBe('BANNED');
    // Schon beim Callback gesperrt → meshtube://auth/callback?error=banned
    const second = await oidcRoundTrip(`app=1&challenge=${challengeOf(VERIFIER)}`);
    const params = deepLinkParams(second.headers.location);
    expect(params.get('error')).toBe('banned');
    expect(params.get('code')).toBeNull();
    idp.profile = { sub: 'sub-app', email: 'app-oidc@test.de', name: 'App Nutzerin' };
  });

  it('kaputte Challenge wird abgewiesen', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/login?app=1&challenge=zu-kurz',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('Altlast: ?app=1 ohne Challenge liefert weiter den Token im Deep-Link', async () => {
    const callback = await oidcRoundTrip('app=1');
    const token = deepLinkParams(callback.headers.location).get('token')!;
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.json().email).toBe('app-oidc@test.de');
  });

  it('Browser-Anmeldung ohne app=1 bleibt unverändert (Cookie + Rücksprung)', async () => {
    const callback = await oidcRoundTrip('next=/studio');
    expect(callback.headers.location).toBe('/studio');
    expect(extractSessionCookie(callback.headers['set-cookie'])).toMatch(/^mt_session=/);
  });
});

describe('native App → Browser (Studio im Custom Tab)', () => {
  const start = (headers: Record<string, string>, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/web-session', headers, payload });
  const pathOf = (absolute: string) => {
    const url = new URL(absolute);
    return url.pathname + url.search;
  };

  it('Link meldet den Browser an und führt zum Ziel — genau einmal', async () => {
    const res = await start({ authorization: `Bearer ${localToken}` }, { next: '/studio' });
    expect(res.statusCode).toBe(200);
    const { url, expiresIn } = res.json() as { url: string; expiresIn: number };
    expect(expiresIn).toBe(60);
    // absolut über PUBLIC_BASE_URL
    expect(url.startsWith('http://localhost:5173/api/v1/auth/web-session/')).toBe(true);
    expect(new URL(url).searchParams.get('next')).toBe('/studio');

    const open = await app.inject({ method: 'GET', url: pathOf(url) });
    expect(open.statusCode).toBe(302);
    expect(open.headers.location).toBe('/studio');
    const browserCookie = extractSessionCookie(open.headers['set-cookie']);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: browserCookie },
    });
    expect(me.json().email).toBe('handoff@test.de');

    // zweites Öffnen: abgelaufen → Anmeldeseite, das Ziel reist mit
    const again = await app.inject({ method: 'GET', url: pathOf(url) });
    expect(again.statusCode).toBe(302);
    expect(again.headers.location).toBe('/login?error=web_session_expired&next=%2Fstudio');
  });

  it('ohne Ziel zur Startseite; schon angemeldet → keine zusätzliche Session', async () => {
    const { sessions, users } = await import('../src/db/schema.js');
    const { db } = await import('../src/db/index.js');
    const { eq } = await import('drizzle-orm');
    const user = (await db.select().from(users).where(eq(users.email, 'handoff@test.de')).get())!;
    const count = async () =>
      (await db.select().from(sessions).where(eq(sessions.userId, user.id)).all()).length;

    const { url } = (await start({ cookie: localCookie })).json() as { url: string };
    expect(new URL(url).searchParams.has('next')).toBe(false);
    const before = await count();
    const open = await app.inject({
      method: 'GET',
      url: pathOf(url),
      headers: { cookie: localCookie },
    });
    expect(open.headers.location).toBe('/');
    expect(open.headers['set-cookie']).toBeUndefined();
    expect(await count()).toBe(before);
  });

  it('fremde Ziele, Gäste und API-Token bekommen keinen Link', async () => {
    for (const next of ['//evil.example', 'https://evil.example', '/\\evil.example', 'studio']) {
      const res = await start({ cookie: localCookie }, { next });
      expect(res.statusCode, next).toBe(400);
      expect(res.json().error.code).toBe('INVALID_NEXT');
    }
    expect((await start({})).statusCode).toBe(401);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      headers: { cookie: localCookie },
      payload: { name: 'Übergabe', scopes: ['videos:read'] },
    });
    const secret = created.json().secret as string;
    const viaToken = await start({ authorization: `Bearer ${secret}` });
    expect(viaToken.statusCode).toBe(403);
    expect(viaToken.json().error.code).toBe('TOKEN_NOT_ALLOWED');
  });

  it('abgelaufene Codes und gesperrte Konten landen auf der Anmeldeseite', async () => {
    const { createHandoffCode } = await import('../src/services/handoffCodes.js');
    const { users } = await import('../src/db/schema.js');
    const { db } = await import('../src/db/index.js');
    const { eq } = await import('drizzle-orm');

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'gesperrt-web@test.de', password: 'passwort123', displayName: 'Weg' },
    });
    const userId = reg.json().id as string;
    const expired = await createHandoffCode(userId, 'web-session', { now: Date.now() - 61_000 });
    const res = await app.inject({ method: 'GET', url: `/api/v1/auth/web-session/${expired}` });
    expect(res.headers.location).toBe('/login?error=web_session_expired');

    const fresh = await createHandoffCode(userId, 'web-session');
    await db.update(users).set({ bannedAt: Date.now() }).where(eq(users.id, userId));
    const banned = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/web-session/${fresh}?next=/studio`,
    });
    expect(banned.headers.location).toBe('/login?error=banned&next=%2Fstudio');
    expect(banned.headers['set-cookie']).toBeUndefined();
  });
});
