import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string; // erster registrierter Nutzer = Admin
let userCookie: string;
let pngBody: Buffer;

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
  // gültiges Test-PNG (wird serverseitig mit sharp → WebP re-encodiert)
  pngBody = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 140, b: 200 } },
  })
    .png()
    .toBuffer();
});

afterAll(async () => {
  await app.close();
});

function uploadEmote(code: string, cookie: string = adminCookie, body: Buffer = pngBody) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/admin/emotes?code=${encodeURIComponent(code)}`,
    headers: { cookie, 'content-type': 'image/png' },
    payload: body,
  });
}

describe('Emotes', () => {
  it('startet mit leerer Liste (öffentlich abrufbar)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/emotes' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('Admin lädt ein Emote hoch → als WebP öffentlich sichtbar', async () => {
    const up = await uploadEmote('kappa');
    expect(up.statusCode).toBe(200);
    expect(up.json()).toMatchObject({ code: 'kappa' });
    expect(up.json().url).toContain('.webp');

    const list = await app.inject({ method: 'GET', url: '/api/v1/emotes' });
    expect(list.json().map((e: { code: string }) => e.code)).toContain('kappa');
  });

  it('gleicher Code ersetzt das Bild statt zu duplizieren (Upsert)', async () => {
    const first = await uploadEmote('pog');
    const second = await uploadEmote('pog');
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    const list = await app.inject({ method: 'GET', url: '/api/v1/emotes' });
    expect(list.json().filter((e: { code: string }) => e.code === 'pog')).toHaveLength(1);
  });

  it('lehnt ungültige Codes ab (400)', async () => {
    const res = await uploadEmote('hat leerzeichen');
    expect(res.statusCode).toBe(400);
  });

  it('lehnt eine Anfrage ohne Bild ab (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/emotes?code=leer',
      headers: { cookie: adminCookie, 'content-type': 'application/json' },
      payload: { kein: 'bild' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('verweigert Nicht-Admins (403) und Anonyme (401)', async () => {
    const asUser = await uploadEmote('nope', userCookie);
    expect(asUser.statusCode).toBe(403);
    const anon = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/emotes?code=nope',
      headers: { 'content-type': 'image/png' },
      payload: pngBody,
    });
    expect(anon.statusCode).toBe(401);
  });

  it('Admin löscht ein Emote', async () => {
    const up = await uploadEmote('deleteme');
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/emotes/${up.json().id}`,
      headers: { cookie: adminCookie },
    });
    expect(del.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/v1/emotes' });
    expect(list.json().map((e: { code: string }) => e.code)).not.toContain('deleteme');
  });
});
