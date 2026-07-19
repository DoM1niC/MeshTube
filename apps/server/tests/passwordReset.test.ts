import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string;
// WICHTIG: dynamisch NACH createTestApp importieren — ein statischer Import
// würde env.ts vor dem Test-Setup laden (und gegen die Dev-DB laufen).
let sentMailsForTest: { to: string; subject: string; text: string }[];

function lastMailTo(email: string) {
  return [...sentMailsForTest].reverse().find((m) => m.to === email);
}

function tokenFromMail(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  expect(match).toBeTruthy();
  return match![1]!;
}

beforeAll(async () => {
  app = await createTestApp();
  ({ sentMailsForTest } = await import('../src/services/mail.js'));
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'reset-admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
});

afterAll(async () => {
  await app.close();
});

describe('Passwort-Reset', () => {
  it('verschickt einen Link und setzt das Passwort (alte Sessions ungültig)', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'vergessen@test.de', password: 'altespasswort', displayName: 'Vergessen' },
    });
    const oldCookie = extractSessionCookie(reg.headers['set-cookie']);

    const request = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      payload: { email: 'vergessen@test.de' },
    });
    expect(request.statusCode).toBe(200);
    expect(request.json().ok).toBe(true);

    const mail = lastMailTo('vergessen@test.de');
    expect(mail).toBeDefined();
    const token = tokenFromMail(mail!.text);

    const confirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      payload: { token, password: 'neuespasswort' },
    });
    expect(confirm.statusCode).toBe(200);

    // alte Session ist raus
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: oldCookie },
    });
    expect(me.statusCode).toBe(401);

    // altes Passwort ungültig, neues funktioniert
    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'vergessen@test.de', password: 'altespasswort' },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'vergessen@test.de', password: 'neuespasswort' },
    });
    expect(newLogin.statusCode).toBe(200);
  });

  it('Token ist einmalig — zweiter Einsatz schlägt fehl', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      payload: { email: 'vergessen@test.de' },
    });
    const token = tokenFromMail(lastMailTo('vergessen@test.de')!.text);
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      payload: { token, password: 'nochneueres1' },
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      payload: { token, password: 'hackversuch1' },
    });
    expect(second.statusCode).toBe(400);
    expect(second.json().error.code).toBe('INVALID_TOKEN');
  });

  it('unbekannte Adressen bekommen dieselbe Antwort (keine Enumeration), keine Mail', async () => {
    const count = sentMailsForTest.length;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      payload: { email: 'gibtsnicht@test.de' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(sentMailsForTest.length).toBe(count);
  });
});

describe('E-Mail-Verifikation', () => {
  it('Pflicht aktiv: neue Konten müssen bestätigen, bevor der Login klappt', async () => {
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie: adminCookie },
      payload: { requireEmailVerification: true },
    });
    expect(patch.statusCode).toBe(200);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'neuling@test.de', password: 'passwort123', displayName: 'Neuling' },
    });
    expect(reg.statusCode).toBe(201);

    // Login vor Bestätigung → blockiert
    const early = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'neuling@test.de', password: 'passwort123' },
    });
    expect(early.statusCode).toBe(403);
    expect(early.json().error.code).toBe('EMAIL_UNVERIFIED');

    // Link aus der Registrierungs-Mail einlösen
    const mail = lastMailTo('neuling@test.de');
    expect(mail).toBeDefined();
    const token = tokenFromMail(mail!.text);
    const verify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token },
    });
    expect(verify.statusCode).toBe(200);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'neuling@test.de', password: 'passwort123' },
    });
    expect(login.statusCode).toBe(200);

    // Bestandskonto (vor Aktivierung registriert) bleibt unbehelligt
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'reset-admin@test.de', password: 'passwort123' },
    });
    expect(adminLogin.statusCode).toBe(200);

    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie: adminCookie },
      payload: { requireEmailVerification: false },
    });
  });
});
