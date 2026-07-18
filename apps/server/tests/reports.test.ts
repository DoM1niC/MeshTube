import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string; // erster registrierter Nutzer = Admin
let reporterCookie: string;
let videoId: string;

beforeAll(async () => {
  app = await createTestApp();
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
  const reporter = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'reporter@test.de', password: 'passwort123', displayName: 'Reporter' },
  });
  reporterCookie = extractSessionCookie(reporter.headers['set-cookie']);

  // Video-Draft des Admins — die Existenz reicht zum Melden
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: adminCookie },
  });
  const channelId = mine.json()[0].id;
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: adminCookie },
    payload: { channelId, filename: 'report-video.mp4', title: 'Report-Video' },
  });
  videoId = draft.json().id;
});

afterAll(async () => {
  await app.close();
});

function report(cookie: string, id: string = videoId) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/videos/${id}/report`,
    headers: { cookie },
    payload: { reason: 'other', detail: 'Testmeldung' },
  });
}

describe('Meldungen (Reports)', () => {
  it('meldet ein Video (201)', async () => {
    const res = await report(reporterCookie);
    expect(res.statusCode).toBe(201);
  });

  it('lehnt eine zweite offene Meldung desselben Nutzers ab (409)', async () => {
    const res = await report(reporterCookie);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ALREADY_REPORTED');
  });

  it('404 für ein nicht existierendes Video', async () => {
    const res = await report(reporterCookie, 'gibtsnicht');
    expect(res.statusCode).toBe(404);
  });

  it('401 ohne Anmeldung', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/report`,
      payload: { reason: 'other' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('Admin sieht die Meldung gruppiert nach Video', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reports',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    const group = res.json().find((g: { video: { id: string } }) => g.video.id === videoId);
    expect(group).toBeTruthy();
    expect(group.openCount).toBeGreaterThanOrEqual(1);
  });

  it('verweigert die Admin-Liste für normale Nutzer (403)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reports',
      headers: { cookie: reporterCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it('Admin erledigt alle Meldungen eines Videos → Nutzer kann erneut melden', async () => {
    const resolve = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/reports/video/${videoId}/resolve`,
      headers: { cookie: adminCookie },
      payload: { status: 'resolved' },
    });
    expect(resolve.statusCode).toBe(200);

    // keine offenen Meldungen mehr für dieses Video
    const open = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reports?status=open',
      headers: { cookie: adminCookie },
    });
    expect(open.json().find((g: { video: { id: string } }) => g.video.id === videoId)).toBeFalsy();

    // erledigte Meldung hebt die Dedup-Sperre auf → erneute Meldung möglich
    const again = await report(reporterCookie);
    expect(again.statusCode).toBe(201);
  });
});
