import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Eigenes Konto aus den Einstellungen (Web + native App): Anzeigename ändern
// (PATCH /users/me) und Passwort ändern (POST /users/me/password).

let app: FastifyInstance;

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

async function login(identifier: string, password: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { identifier, password, returnToken: true },
  });
}

const me = (headers: Record<string, string>) =>
  app.inject({ method: 'GET', url: '/api/v1/auth/me', headers });

async function makeOidc(userId: string) {
  const { db } = await import('../src/db/index.js');
  const { users } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(users).set({ authProvider: 'oidc' }).where(eq(users.id, userId));
}

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

describe('Anzeigename', () => {
  it('ändert den Namen (getrimmt) und liefert den Nutzer zurück', async () => {
    const user = await register('name@test.de', 'Alt');
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { cookie: user.cookie },
      payload: { displayName: '  Neuer Name  ' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: user.id, displayName: 'Neuer Name' });
    expect((await me({ cookie: user.cookie })).json().displayName).toBe('Neuer Name');

    for (const displayName of ['', '   ', 'x'.repeat(65)]) {
      const bad = await app.inject({
        method: 'PATCH',
        url: '/api/v1/users/me',
        headers: { cookie: user.cookie },
        payload: { displayName },
      });
      expect(bad.statusCode, JSON.stringify(displayName)).toBe(400);
    }
    const anon = await app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      payload: { displayName: 'Gast' },
    });
    expect(anon.statusCode).toBe(401);
  });

  it('OIDC-Konten: den Namen pflegt der SSO-Provider', async () => {
    const user = await register('name-oidc@test.de', 'SSO');
    await makeOidc(user.id);
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { cookie: user.cookie },
      payload: { displayName: 'Eigener Name' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('OIDC_MANAGED');
  });
});

describe('Passwort ändern', () => {
  const change = (headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/users/me/password', headers, payload });

  it('beendet alle anderen Sitzungen, die aktuelle bleibt angemeldet', async () => {
    await register('pw@test.de', 'Passwort');
    const here = (await login('pw@test.de', 'passwort123')).json().sessionToken as string;
    const elsewhere = (await login('pw@test.de', 'passwort123')).json().sessionToken as string;
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    const wrong = await change(bearer(here), {
      currentPassword: 'falsch123',
      newPassword: 'neues-passwort',
    });
    // 400, nicht 401 — sonst hielte die App die Sitzung für abgelaufen
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('INVALID_CURRENT_PASSWORD');
    expect((await me(bearer(elsewhere))).statusCode).toBe(200);

    const short = await change(bearer(here), {
      currentPassword: 'passwort123',
      newPassword: 'kurz',
    });
    expect(short.statusCode).toBe(400);

    const ok = await change(bearer(here), {
      currentPassword: 'passwort123',
      newPassword: 'neues-passwort',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
    expect((await me(bearer(here))).statusCode).toBe(200);
    expect((await me(bearer(elsewhere))).statusCode).toBe(401);

    expect((await login('pw@test.de', 'passwort123')).statusCode).toBe(401);
    expect((await login('pw@test.de', 'neues-passwort')).statusCode).toBe(200);
  });

  it('nur lokale Konten, nur per Sitzung (kein API-Token)', async () => {
    const user = await register('pw-oidc@test.de', 'PwSso');
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      headers: { cookie: user.cookie },
      payload: { name: 'Passwort', scopes: ['videos:write'] },
    });
    const viaToken = await change(
      { authorization: `Bearer ${created.json().secret as string}` },
      { currentPassword: 'passwort123', newPassword: 'neues-passwort' },
    );
    expect(viaToken.statusCode).toBe(403);
    expect(viaToken.json().error.code).toBe('TOKEN_NOT_ALLOWED');

    await makeOidc(user.id);
    const res = await change(
      { cookie: user.cookie },
      { currentPassword: 'passwort123', newPassword: 'neues-passwort' },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NOT_LOCAL_ACCOUNT');
  });
});
