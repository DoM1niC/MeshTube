import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string;
let channelId: string;

async function createReadyVideo(title: string, isShort = false): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: adminCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', isShort, originalPath: `videos/${id}/original.mp4` })
    .where(eq(videos.id, id));
  return id;
}

async function captionJobs(): Promise<{ videoId: string; status: string; lang: string | null }[]> {
  const { db } = await import('../src/db/index.js');
  const { transcodeJobs } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  const rows = await db.select().from(transcodeJobs).where(eq(transcodeJobs.type, 'caption')).all();
  return rows.map((r) => ({ videoId: r.videoId, status: r.status, lang: r.captionLang }));
}

const patchSettings = (patch: Record<string, unknown>) =>
  app.inject({
    method: 'PATCH',
    url: '/api/v1/admin/settings',
    headers: { cookie: adminCookie },
    payload: patch,
  });

beforeAll(async () => {
  app = await createTestApp();
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: adminCookie },
  });
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
});

describe('Fehlende Auto-Untertitel nachrüsten', () => {
  it('reiht beim Umstellen nur ein, was im Geltungsbereich liegt und keine Spur hat', async () => {
    const plain = await createReadyVideo('Ohne Spur');
    const short = await createReadyVideo('Short', true);
    const captioned = await createReadyVideo('Mit Spur');
    await app.inject({
      method: 'PUT',
      url: `/api/v1/videos/${captioned}/captions/de`,
      headers: { cookie: adminCookie, 'content-type': 'text/vtt' },
      payload: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHallo\n',
    });
    // Entwurf ohne fertiges Video: bleibt außen vor
    await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: adminCookie },
      payload: { channelId, filename: 'entwurf.mp4', title: 'Entwurf' },
    });

    expect(await captionJobs()).toEqual([]);
    const res = await patchSettings({ autoCaptionLang: 'de', autoCaptionScope: 'videos' });
    expect(res.statusCode).toBe(200);
    expect(await captionJobs()).toEqual([{ videoId: plain, status: 'pending', lang: 'de' }]);

    // Solange ein Job offen ist, kommt kein weiterer Schub
    await patchSettings({ autoCaptionScope: 'all' });
    expect(await captionJobs()).toHaveLength(1);

    // Job scheitert (kein Ton): Das Video wird nicht noch einmal eingereiht,
    // der Short kommt jetzt dran
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    await db.update(transcodeJobs).set({ status: 'failed' });
    const { continueCaptionBackfill } = await import('../src/services/captionBackfill.js');
    expect(await continueCaptionBackfill()).toBe(1);
    const jobs = await captionJobs();
    expect(jobs.filter((j) => j.videoId === plain)).toHaveLength(1);
    expect(jobs.find((j) => j.videoId === short)?.status).toBe('pending');

    // Alles erledigt: nichts mehr einzureihen, auch nicht nach erneutem Nachsehen
    await db.update(transcodeJobs).set({ status: 'done' });
    expect(await continueCaptionBackfill()).toBe(0);
    expect(await continueCaptionBackfill({ recheck: true })).toBe(0);
  });

  it('holt Untertitel-Jobs erst nach allem, was ein Video abspielbar macht', async () => {
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    await db.delete(transcodeJobs);
    const a = await createReadyVideo('A');
    const b = await createReadyVideo('B');
    await db.insert(transcodeJobs).values([
      { id: uuidv7(), videoId: a, type: 'caption', captionLang: 'de', createdAt: 1 },
      { id: uuidv7(), videoId: b, type: 'transcode', createdAt: 2 },
    ]);
    const runner = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/runners',
      headers: { cookie: adminCookie },
      payload: { name: 'r' },
    });
    const claim = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/runner/jobs/claim',
        headers: { authorization: `Bearer ${runner.json().token}` },
      });
    expect((await claim()).json().job.type).toBe('transcode');
    expect((await claim()).json().job.type).toBe('caption');
  });

  it('tut nichts, solange Auto-Untertitel aus sind', async () => {
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    await db.delete(transcodeJobs);
    await createReadyVideo('Später');
    await patchSettings({ autoCaptionScope: 'none' });
    expect(await captionJobs()).toEqual([]);
    await patchSettings({ autoCaptionLang: '', autoCaptionScope: 'all' });
    expect(await captionJobs()).toEqual([]);
  });
});
