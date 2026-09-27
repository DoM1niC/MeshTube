import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string;
let userCookie: string;

beforeAll(async () => {
  app = await createTestApp();
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
  const user = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'user@test.de', password: 'passwort123', displayName: 'User' },
  });
  userCookie = extractSessionCookie(user.headers['set-cookie']);
});

afterAll(async () => {
  await app.close();
});

async function patchSettings(cookie: string, payload: object) {
  return app.inject({
    method: 'PATCH',
    url: '/api/v1/admin/settings',
    headers: { cookie },
    payload,
  });
}

describe('Admin-Settings-Zugriff', () => {
  it('blockt Nicht-Admins (403) und Anonyme (401)', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/v1/admin/settings' });
    expect(anon.statusCode).toBe(401);
    const asUser = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings',
      headers: { cookie: userCookie },
    });
    expect(asUser.statusCode).toBe(403);
  });

  it('liefert Settings für Admins — ohne Klartext-Secret', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.oidcClientSecret).toBeUndefined();
    expect(body.oidcClientSecretSet).toBe(false);
  });
});

describe('Umschaltbare Anmeldewege', () => {
  it('geschlossene Registrierung → Registrieren wird abgelehnt', async () => {
    const patch = await patchSettings(adminCookie, { registrationMode: 'closed' });
    expect(patch.statusCode).toBe(200);

    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'neu@test.de', password: 'passwort123', displayName: 'Neu' },
    });
    expect(register.statusCode).toBe(403);
    expect(register.json().error.code).toBe('REGISTRATION_CLOSED');

    await patchSettings(adminCookie, { registrationMode: 'open' });
  });

  it('verhindert das Abschalten aller Anmeldewege', async () => {
    const res = await patchSettings(adminCookie, { authLocalEnabled: false });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NO_AUTH_METHOD');
  });

  it('verlangt Issuer + Client-ID zum Aktivieren von OIDC', async () => {
    const res = await patchSettings(adminCookie, { authOidcEnabled: true });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('OIDC_INCOMPLETE');
  });

  it('deaktivierte lokale Anmeldung → Login und Registrierung werden abgelehnt', async () => {
    const enableOidc = await patchSettings(adminCookie, {
      authOidcEnabled: true,
      oidcIssuerUrl: 'https://sso.example.com/realms/test',
      oidcClientId: 'meshtube',
    });
    expect(enableOidc.statusCode).toBe(200);
    const disableLocal = await patchSettings(adminCookie, { authLocalEnabled: false });
    expect(disableLocal.statusCode).toBe(200);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'admin@test.de', password: 'passwort123' },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json().error.code).toBe('AUTH_METHOD_DISABLED');

    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'neu2@test.de', password: 'passwort123', displayName: 'Neu2' },
    });
    expect(register.statusCode).toBe(403);

    // Konfiguration spiegelt sich im öffentlichen Instanz-Config wider
    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().auth).toEqual({ local: false, oidc: true });

    await patchSettings(adminCookie, { authLocalEnabled: true, authOidcEnabled: false });
  });
});

describe('Shorts-Grenze im öffentlichen Config', () => {
  it('folgt der Admin-Einstellung (die Upload-Seite nennt sie)', async () => {
    const before = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(before.json().shortMaxSeconds).toBe(180);
    await patchSettings(adminCookie, { shortMaxSeconds: 90 });
    const after = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(after.json().shortMaxSeconds).toBe(90);
    await patchSettings(adminCookie, { shortMaxSeconds: 180 });
  });
});

describe('Rechtliche Seiten (Impressum/Datenschutz/Weiterleitung)', () => {
  it('sind im Config standardmäßig leer ({ text, url })', async () => {
    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().legal).toEqual({
      imprint: { text: '', url: '' },
      privacy: { text: '', url: '' },
      terms: { text: '', url: '' },
      contact: { text: '', url: '' },
    });
  });

  it('übernimmt Texte UND Weiterleitungs-URLs in den öffentlichen Config', async () => {
    const patch = await patchSettings(adminCookie, {
      imprint: 'Angaben gemäß § 5 TMG …',
      privacyPolicyUrl: 'https://example.org/datenschutz',
    });
    expect(patch.statusCode).toBe(200);

    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    const legal = config.json().legal;
    expect(legal.imprint).toEqual({ text: 'Angaben gemäß § 5 TMG …', url: '' });
    // Weiterleitung: url gesetzt, text leer
    expect(legal.privacy).toEqual({ text: '', url: 'https://example.org/datenschutz' });
    expect(legal.terms).toEqual({ text: '', url: '' }); // ungesetzt → Menüpunkt aus
  });

  it('lehnt eine ungültige Weiterleitungs-URL ab', async () => {
    const res = await patchSettings(adminCookie, { imprintUrl: 'kein-link' });
    expect(res.statusCode).toBe(400);
  });

  it('nur Admins dürfen die Texte/URLs setzen (Nutzer 403)', async () => {
    const res = await patchSettings(userCookie, { imprint: 'Hack' });
    expect(res.statusCode).toBe(403);
  });
});

describe('Instanz-Erscheinungsbild (Name + Akzentfarbe)', () => {
  it('Name und Akzentfarbe landen in der öffentlichen Konfiguration', async () => {
    const patch = await patchSettings(adminCookie, {
      instanceName: 'LocalTube',
      accentColor: '#2563EB',
    });
    expect(patch.statusCode).toBe(200);

    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().instanceName).toBe('LocalTube');
    // Großschreibung wird normalisiert — der Wert landet roh in einer CSS-Variable
    expect(config.json().accentColor).toBe('#2563eb');
  });

  it('der Instanz-Actor trägt den eingestellten Namen (nicht die Software-Marke)', async () => {
    const actor = await app.inject({ method: 'GET', url: '/ap/actor' });
    expect(actor.statusCode).toBe(200);
    expect(actor.json().name).toBe('LocalTube');
  });

  it('akzeptiert die Kurzform #abc und lehnt Unfug ab', async () => {
    const short = await patchSettings(adminCookie, { accentColor: '#0f0' });
    expect(short.statusCode).toBe(200);
    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().accentColor).toBe('#00ff00');

    for (const bad of ['rot', '#12345', 'red; }</style><script>', '']) {
      const res = await patchSettings(adminCookie, { accentColor: bad });
      expect(res.statusCode).toBe(400);
    }
  });

  it('lässt sich auf die Standardfarbe zurücksetzen', async () => {
    const { DEFAULT_ACCENT_COLOR } = await import('@meshtube/shared');
    const res = await patchSettings(adminCookie, { accentColor: DEFAULT_ACCENT_COLOR });
    expect(res.statusCode).toBe(200);
    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().accentColor).toBe(DEFAULT_ACCENT_COLOR);

    await patchSettings(adminCookie, { instanceName: 'MeshTube' });
  });
});
