import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Push-Nachrichten und Mails entstehen ohne Anfrage — sie gehen in der
// gemerkten Sprache des Empfängers raus (users.locale). Gemerkt wird bei
// Registrierung und Anmeldung (nur, wenn die Anfrage etwas über die Sprache
// sagt) und bei jedem Wechsel in der Oberfläche (PATCH /users/me/locale).

let app: FastifyInstance;
// dynamisch NACH createTestApp — ein statischer Import träfe die Standard-DB
let sentMailsForTest: { to: string; subject: string; text: string }[];

beforeAll(async () => {
  app = await createTestApp();
  ({ sentMailsForTest } = await import('../src/services/mail.js'));
});

afterAll(async () => {
  await app.close();
});

async function me(cookie: string): Promise<{ locale: string | null }> {
  return (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } })).json();
}

function lastMailTo(email: string) {
  return [...sentMailsForTest].reverse().find((m) => m.to === email);
}

describe('Gemerkte Sprache', () => {
  it('Registrierung merkt die Sprache der Anfrage', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'accept-language': 'en-US,en;q=0.9' },
      payload: { email: 'english@locale.test', password: 'passwort123', displayName: 'English' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().locale).toBe('en');
    expect((await me(extractSessionCookie(res.headers['set-cookie']))).locale).toBe('en');
  });

  it('Anmeldung ohne Sprachangabe (Skript) lässt sie stehen, mit Cookie ändert sie sie', async () => {
    const login = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers,
        payload: { identifier: 'english@locale.test', password: 'passwort123' },
      });
    expect((await login({})).json().locale).toBe('en');
    expect((await login({ cookie: 'mt_locale=de' })).json().locale).toBe('de');
  });

  it('Wechsel in der Oberfläche: PATCH /users/me/locale', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'wechsel@locale.test', password: 'passwort123', displayName: 'Wechsel' },
    });
    const cookie = extractSessionCookie(reg.headers['set-cookie']);
    expect(reg.json().locale).toBeNull();

    const patch = (locale: string) =>
      app.inject({
        method: 'PATCH',
        url: '/api/v1/users/me/locale',
        headers: { cookie },
        payload: { locale },
      });
    expect((await patch('en')).statusCode).toBe(200);
    expect((await me(cookie)).locale).toBe('en');
    expect((await patch('fr')).statusCode).toBe(400);
  });

  it('Passwort-Reset-Mail in der Sprache des Kontos, nicht der anfragenden Seite', async () => {
    // wechsel@locale.test steht auf 'en'; die Anfrage selbst sagt nichts
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      payload: { email: 'wechsel@locale.test' },
    });
    const mail = lastMailTo('wechsel@locale.test');
    expect(mail?.subject).toBe('Reset your password');
    expect(mail?.text).toContain('valid for 1 hour');
    expect(mail?.text).not.toContain('{link}');
  });

  it('ohne gemerkte Sprache bleibt es Deutsch', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'deutsch@locale.test', password: 'passwort123', displayName: 'Deutsch' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      payload: { email: 'deutsch@locale.test' },
    });
    expect(lastMailTo('deutsch@locale.test')?.subject).toBe('Passwort zurücksetzen');
  });
});
