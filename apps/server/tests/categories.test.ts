import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string; // erster registrierter Nutzer = Admin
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

describe('Video-Kategorien', () => {
  it('liefert das vorbefüllte Standard-Set öffentlich', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/categories' });
    expect(res.statusCode).toBe(200);
    const list = res.json() as { slug: string; name: string }[];
    expect(list.length).toBeGreaterThanOrEqual(12);
    expect(list.map((c) => c.slug)).toContain('musik');
    // nach position sortiert → Musik zuerst
    expect(list[0]?.slug).toBe('musik');
  });

  it('lässt Admins eine Kategorie anlegen (Slug abgeleitet)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/categories',
      headers: { cookie: adminCookie },
      payload: { name: 'Autos & Technik' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().slug).toBe('autos-und-technik');
  });

  it('verhindert doppelte Slugs', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/categories',
      headers: { cookie: adminCookie },
      payload: { name: 'Musik' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('verweigert normalen Nutzern die Verwaltung', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/categories',
      headers: { cookie: userCookie },
      payload: { name: 'Verboten' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('benennt um und löscht wieder', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/categories',
      headers: { cookie: adminCookie },
      payload: { name: 'Vorläufig' },
    });
    const id = created.json().id as string;

    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/categories/${id}`,
      headers: { cookie: adminCookie },
      payload: { name: 'Endgültig' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().name).toBe('Endgültig');

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/categories/${id}`,
      headers: { cookie: adminCookie },
    });
    expect(del.statusCode).toBe(200);
  });

  it('gibt bei unbekanntem Kategorie-Filter einen leeren Feed zurück', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=video&category=gibt-es-nicht',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([]);
  });
});
