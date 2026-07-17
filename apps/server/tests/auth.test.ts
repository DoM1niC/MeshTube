import type { FastifyInstance } from 'fastify';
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
  it('macht den ersten registrierten Nutzer zum Admin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'erster@test.de', password: 'passwort123', displayName: 'Erster' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().role).toBe('admin');
  });

  it('gibt dem zweiten Nutzer die Rolle user', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'zweiter@test.de', password: 'passwort123', displayName: 'Zweiter' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().role).toBe('user');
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
      payload: { email: 'erster@test.de', password: 'falsches-passwort' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('meldet an, liefert /me und meldet wieder ab', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'erster@test.de', password: 'passwort123' },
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
});
