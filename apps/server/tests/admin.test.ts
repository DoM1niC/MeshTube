import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string;
let userCookie: string;
let userId: string;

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
    payload: { email: 'opfer@test.de', password: 'passwort123', displayName: 'Opfer' },
  });
  userCookie = extractSessionCookie(user.headers['set-cookie']);
  userId = user.json().id;
});

afterAll(async () => {
  await app.close();
});

describe('Nutzer-Moderation', () => {
  it('listet Nutzer mit Suche', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users?q=opfer',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0].email).toBe('opfer@test.de');
  });

  it('Sperren wirft den Nutzer sofort aus der Session und blockt Login', async () => {
    const ban = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${userId}`,
      headers: { cookie: adminCookie },
      payload: { banned: true },
    });
    expect(ban.statusCode).toBe(200);

    // bestehende Session ist sofort ungültig
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: userCookie },
    });
    expect(me.statusCode).toBe(401);

    // Login wird geblockt
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'opfer@test.de', password: 'passwort123' },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json().error.code).toBe('BANNED');

    // Entsperren → Login geht wieder
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${userId}`,
      headers: { cookie: adminCookie },
      payload: { banned: false },
    });
    const loginAfter = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'opfer@test.de', password: 'passwort123' },
    });
    expect(loginAfter.statusCode).toBe(200);
    userCookie = extractSessionCookie(loginAfter.headers['set-cookie']);
  });

  it('verhindert Selbst-Verwaltung und das Sperren von Admins', async () => {
    const adminsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users?q=admin',
      headers: { cookie: adminCookie },
    });
    const adminId = adminsRes.json().items[0].id;
    const self = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${adminId}`,
      headers: { cookie: adminCookie },
      payload: { banned: true },
    });
    expect(self.statusCode).toBe(400);
    expect(self.json().error.code).toBe('CANNOT_MODIFY_SELF');
  });

  it('Rollenwechsel funktioniert und wird auditiert', async () => {
    const promote = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${userId}`,
      headers: { cookie: adminCookie },
      payload: { role: 'admin' },
    });
    expect(promote.statusCode).toBe(200);

    const audit = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit',
      headers: { cookie: adminCookie },
    });
    // /admin/audit liefert seit dem Filter-Feature { entries, actions }
    const actions = audit.json().entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('user.role');
    expect(actions).toContain('user.ban');

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${userId}`,
      headers: { cookie: adminCookie },
      payload: { role: 'user' },
    });
  });
});

describe('Inhalts-Moderation', () => {
  it('Admin kann fremde Videos auflisten und löschen', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: userCookie },
    });
    const channelId = mine.json()[0].id;
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: userCookie },
      payload: { channelId, filename: 'fremdes-video.mp4' },
    });
    const videoId = draft.json().id;

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/videos?q=fremdes',
      headers: { cookie: adminCookie },
    });
    expect(list.json().items.map((v: { id: string }) => v.id)).toContain(videoId);

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(del.statusCode).toBe(200);
  });

  it('Admin kann fremde Nicht-Standard-Kanäle löschen, Standard-Kanäle nicht', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: userCookie },
      payload: { name: 'Zweitkanal' },
    });
    const channelId = created.json().id;

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/channels/${channelId}`,
      headers: { cookie: adminCookie },
    });
    expect(del.statusCode).toBe(200);

    const channels = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/channels',
      headers: { cookie: adminCookie },
    });
    const defaultChannel = channels
      .json()
      .items.find(
        (c: { isDefault: boolean; owner: { email: string } }) =>
          c.isDefault && c.owner.email === 'opfer@test.de',
      );
    const delDefault = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/channels/${defaultChannel.id}`,
      headers: { cookie: adminCookie },
    });
    expect(delDefault.statusCode).toBe(400);
  });

  it('Nutzer löschen entfernt Kanäle und Videos mit', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'wegwerf@test.de', password: 'passwort123', displayName: 'Wegwerf' },
    });
    const wegwerfId = reg.json().id;
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/users/${wegwerfId}`,
      headers: { cookie: adminCookie },
    });
    expect(del.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users?q=wegwerf',
      headers: { cookie: adminCookie },
    });
    expect(list.json().items).toHaveLength(0);
  });

  it('Stats-Endpoint liefert Kennzahlen', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/stats',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().users).toBeGreaterThanOrEqual(2);
  });

  it('Kanal sperren blendet Kanal + Videos öffentlich aus', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: userCookie },
    });
    const channel = mine.json()[0];

    // öffentliches, fertiges Video im Kanal anlegen
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: userCookie },
      payload: { channelId: channel.id, filename: 'sperrbar.mp4', title: 'Sperrbar' },
    });
    const videoId = draft.json().id as string;
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: userCookie },
      payload: { visibility: 'public' },
    });
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({ status: 'ready', visibility: 'public', publishedAt: Date.now() })
      .where(eq(videos.id, videoId));

    // vor der Sperre: als Gast abrufbar
    expect((await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}` })).statusCode).toBe(
      200,
    );

    // sperren
    const ban = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/channels/${channel.id}`,
      headers: { cookie: adminCookie },
      payload: { banned: true },
    });
    expect(ban.statusCode).toBe(200);

    // Gast: Video-Watch + Kanalseite → 404, Feed enthält es nicht
    expect((await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}` })).statusCode).toBe(
      404,
    );
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/channels/${channel.handle}` })).statusCode,
    ).toBe(404);
    const feed = await app.inject({ method: 'GET', url: '/api/v1/videos/feed' });
    expect(feed.json().items.map((v: { id: string }) => v.id)).not.toContain(videoId);

    // Owner sieht sein Video weiterhin
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/videos/${videoId}`,
          headers: { cookie: userCookie },
        })
      ).statusCode,
    ).toBe(200);

    // in der Admin-Kanalliste als gesperrt markiert
    const channels = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/channels',
      headers: { cookie: adminCookie },
    });
    expect(channels.json().items.find((c: { id: string }) => c.id === channel.id).banned).toBe(
      true,
    );

    // entsperren → wieder öffentlich abrufbar
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/channels/${channel.id}`,
      headers: { cookie: adminCookie },
      payload: { banned: false },
    });
    expect((await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}` })).statusCode).toBe(
      200,
    );
  });
});
