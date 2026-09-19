import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// „Mit dem Smartphone anmelden" (Fernseher): Code am Fernseher anfordern, am
// Handy bestätigen, der Fernseher holt sich GENAU EINMAL eine eigene Session.

let app: FastifyInstance;
let phone: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function start(deviceName = 'Wohnzimmer-TV') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/device',
    payload: { deviceName },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    verificationUrlComplete: string;
    expiresIn: number;
    interval: number;
  };
}

function poll(deviceCode: string) {
  return app.inject({ method: 'POST', url: '/api/v1/auth/device/token', payload: { deviceCode } });
}

beforeAll(async () => {
  app = await createTestApp();
  phone = await register('handy@example.com', 'Handy');
});

afterAll(async () => {
  await app.close();
});

describe('Anmeldung per Smartphone', () => {
  it('Code bestätigen → der Fernseher bekommt einmal eine Session', async () => {
    const login = await start();
    expect(login.userCode).toMatch(/^\d{4}-\d{4}$/);
    expect(login.verificationUrlComplete).toBe(`${login.verificationUrl}?code=${login.userCode}`);
    expect(login.interval).toBeGreaterThan(0);

    // Noch nicht bestätigt
    const pending = await poll(login.deviceCode);
    expect(pending.statusCode).toBe(202);
    expect(pending.json()).toEqual({ status: 'pending' });

    // Handy sieht, welches Gerät sich anmelden will — Eingabe tolerant
    const sloppy = login.userCode.replace('-', ' ');
    const info = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/device/${encodeURIComponent(sloppy)}`,
      headers: { cookie: phone },
    });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ userCode: login.userCode, deviceName: 'Wohnzimmer-TV' });

    const approve = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/device/${login.userCode}/approve`,
      headers: { cookie: phone },
    });
    expect(approve.statusCode).toBe(200);

    const done = await poll(login.deviceCode);
    expect(done.statusCode).toBe(200);
    const body = done.json() as { user: { email: string }; sessionToken: string };
    expect(body.user.email).toBe('handy@example.com');
    // Die neue Session funktioniert per Bearer (App) …
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${body.sessionToken}` },
    });
    expect(me.statusCode).toBe(200);
    // … und ist eine EIGENE (nicht die des Handys)
    expect(`mt_session=${body.sessionToken}`).not.toBe(phone);

    // Ein zweites Einlösen bekommt nichts mehr
    const again = await poll(login.deviceCode);
    expect(again.statusCode).toBe(410);
    // Der Code ist verbraucht — auch am Handy nicht mehr aufrufbar
    const reuse = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/device/${login.userCode}/approve`,
      headers: { cookie: phone },
    });
    expect(reuse.statusCode).toBe(404);
  });

  it('Ablehnen → der Fernseher bekommt keine Session', async () => {
    const login = await start();
    const deny = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/device/${login.userCode}/deny`,
      headers: { cookie: phone },
    });
    expect(deny.statusCode).toBe(200);
    const res = await poll(login.deviceCode);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('DEVICE_LOGIN_DENIED');
  });

  it('Bestätigen nur mit Anmeldung, unbekannte Codes sind 404', async () => {
    const login = await start();
    const anon = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/device/${login.userCode}/approve`,
    });
    expect(anon.statusCode).toBe(401);
    // Ein anderer (nie vergebener) Code: der offene Vorgang plus 1 in der letzten Stelle
    const digits = login.userCode.replace('-', '');
    const other = `${digits.slice(0, 7)}${(Number(digits[7]) + 1) % 10}`;
    const unknown = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/device/${other}`,
      headers: { cookie: phone },
    });
    expect(unknown.statusCode).toBe(404);
    // Zu kurz oder mit Buchstaben statt Ziffern ist nie gültig
    for (const bad of ['1234-567', 'ABCD-EFGH']) {
      const invalid = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/device/${bad}`,
        headers: { cookie: phone },
      });
      expect(invalid.statusCode).toBe(404);
    }
    // Der Vorgang bleibt unberührt offen
    expect((await poll(login.deviceCode)).statusCode).toBe(202);
  });

  it('Abgelaufene Codes lassen sich weder bestätigen noch einlösen', async () => {
    const { startDeviceLogin, decideDeviceLogin, pollDeviceLogin, DEVICE_LOGIN_TTL_MS } =
      await import('../src/services/deviceLogins.js');
    const past = Date.now() - DEVICE_LOGIN_TTL_MS - 1000;
    const login = await startDeviceLogin('Alter Fernseher', past);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: phone },
    });
    expect(await decideDeviceLogin(login.userCode, me.json().id as string, true)).toBe(false);
    expect(await pollDeviceLogin(login.deviceCode)).toEqual({ status: 'expired' });
  });

  it('Falsches Geräte-Geheimnis → abgelaufen, keine Auskunft über andere Vorgänge', async () => {
    const res = await poll('x'.repeat(43));
    expect(res.statusCode).toBe(410);
  });
});

describe('Rücksprung nach dem Login (OIDC ?next=)', () => {
  it('nimmt nur eigene relative Pfade an', async () => {
    const { safeNextPath } = await import('../src/routes/oidc.js');
    expect(safeNextPath('/tv?code=1234-5678')).toBe('/tv?code=1234-5678');
    expect(safeNextPath('/')).toBe('/');
    // Für Browser absolute Ziele → offener Redirect
    for (const bad of [
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      'tv',
      '',
      null,
    ]) {
      expect(safeNextPath(bad)).toBeNull();
    }
    expect(safeNextPath(`/${'a'.repeat(400)}`)).toBeNull();
  });
});
