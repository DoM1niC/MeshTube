import type { FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

describe('Registrierung', () => {
  it('macht den ersten registrierten Nutzer zum Admin (mit explizitem Benutzernamen)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'erster@test.de',
        username: 'erster',
        password: 'passwort123',
        displayName: 'Erster',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().role).toBe('admin');
    expect(res.json().username).toBe('erster');
  });

  it('gibt dem zweiten Nutzer die Rolle user und leitet den Benutzernamen ab', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'zweiter@test.de', password: 'passwort123', displayName: 'Zweiter Nutzer' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().role).toBe('user');
    // ohne Feld: aus dem Anzeigenamen abgeleitet (sluggifiziert)
    expect(res.json().username).toBe('zweiter-nutzer');
  });

  it('lehnt doppelte Benutzernamen ab (409, case-insensitiv)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'anders@test.de',
        username: 'ERSTER',
        password: 'passwort123',
        displayName: 'Anders',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('USERNAME_TAKEN');
  });

  it('lehnt ungültige Benutzernamen ab (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'ungueltig@test.de',
        username: 'hat leer@zeichen',
        password: 'passwort123',
        displayName: 'Ungültig',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('lehnt doppelte E-Mail-Adressen ab (409, case-insensitiv)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'ERSTER@test.de', password: 'passwort123', displayName: 'Doppelt' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
  });

  it('validiert Eingaben (zu kurzes Passwort → 400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'kurz@test.de', password: 'kurz', displayName: 'Kurz' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Login / Session', () => {
  it('lehnt falsche Passwörter ab (401)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'erster@test.de', password: 'falsches-passwort' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('meldet per Benutzername an (case-insensitiv)', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'ERSTER', password: 'passwort123' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ email: 'erster@test.de', username: 'erster' });
  });

  it('liefert für unbekannte Kennung denselben 401 (kein Enumeration-Leck)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'gibtsnicht', password: 'egal' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('meldet per E-Mail an, liefert /me und meldet wieder ab', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'erster@test.de', password: 'passwort123' },
    });
    expect(login.statusCode).toBe(200);
    const cookie = extractSessionCookie(login.headers['set-cookie']);

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: 'erster@test.de', role: 'admin' });

    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(200);

    const meAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie },
    });
    expect(meAfter.statusCode).toBe(401);
  });

  it('liefert 401 ohne Session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('sperrt ein Konto nach zu vielen Fehlversuchen (429, Brute-Force-Schutz)', async () => {
    // Eindeutige, nicht existierende Kennung → kein State-Leak zwischen Läufen
    const identifier = `lockout-${uuidv7()}`;
    // Die ersten 10 Fehlversuche liefern regulär 401
    for (let i = 0; i < 10; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { identifier, password: 'falsch' },
      });
      expect(res.statusCode).toBe(401);
    }
    // ab dem 11. Versuch wird das Konto gesperrt
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier, password: 'falsch' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('TOO_MANY_ATTEMPTS');
  });
});

describe('Avatar-Upload nur für lokale Konten', () => {
  // 1x1-PNG — sharp braucht ein echtes Bild
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  it('lokales Konto darf hochladen, OIDC-Konto bekommt 403', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'avatar@test.de', password: 'passwort123', displayName: 'Avatar' },
    });
    const cookie = extractSessionCookie(reg.headers['set-cookie']);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/avatar',
      headers: { cookie, 'content-type': 'image/png' },
      payload: PNG,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().url).toContain('/media/avatars/');

    // Konto auf OIDC umstellen → Upload wird abgelehnt (SSO verwaltet das Bild)
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(users)
      .set({ authProvider: 'oidc' })
      .where(eq(users.email, 'avatar@test.de'));

    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/avatar',
      headers: { cookie, 'content-type': 'image/png' },
      payload: PNG,
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('OIDC_MANAGED');
  });
});
