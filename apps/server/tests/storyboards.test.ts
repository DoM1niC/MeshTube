import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let runnerToken: string;
let channelId: string;

const runner = () => ({ authorization: `Bearer ${runnerToken}` });

const storyboard = (stamp: number) => ({
  path: `thumbs/storyboard-${stamp}.jpg`,
  tileWidth: 160,
  tileHeight: 90,
  columns: 10,
  rows: 3,
  count: 25,
  intervalSeconds: 4.8,
});

async function claim(capabilities?: string[]) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/runner/jobs/claim',
    headers: runner(),
    ...(capabilities ? { payload: { capabilities } } : {}),
  });
  return res.json().job as { id: string; type: string; videoId: string } | null;
}

/** Fertiges Video über den normalen Weg: Upload abgeschlossen → Transcode-Job → abgeschlossen. */
async function readyVideo(title: string, withStoryboard: boolean): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4` },
  });
  const id = draft.json().id as string;
  const { markUploadComplete } = await import('../src/services/videos.js');
  const { createTranscodeJob } = await import('../src/services/transcodeJobs.js');
  await markUploadComplete(id, `videos/${id}/original.mp4`);
  await createTranscodeJob(id);
  const job = await claim(['storyboard']);
  expect(job?.type).toBe('transcode');
  const done = await app.inject({
    method: 'POST',
    url: `/api/v1/runner/jobs/${job!.id}/complete`,
    headers: runner(),
    payload: {
      durationSeconds: 120,
      isShort: false,
      ...(withStoryboard ? { storyboard: storyboard(1) } : {}),
    },
  });
  expect(done.statusCode).toBe(200);
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'sb@test.de', password: 'passwort123', displayName: 'Storyboard' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  channelId = mine.json()[0].id;
  const r = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/runners',
    headers: { cookie },
    payload: { name: 'sb-runner' },
  });
  runnerToken = r.json().token;
});

afterAll(async () => {
  await app.close();
});

describe('Vorschaubilder beim Spulen', () => {
  it('der Bildstreifen aus dem Transcode steht am Video', async () => {
    const id = await readyVideo('mit-streifen', true);
    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie },
    });
    const sb = video.json().storyboard;
    expect(sb).toMatchObject({
      tileWidth: 160,
      tileHeight: 90,
      columns: 10,
      count: 25,
      intervalSeconds: 4.8,
    });
    expect(sb.url).toContain(`/media/videos/${id}/thumbs/storyboard-1.jpg`);
  });

  it('rüstet ältere Videos nach – nur für Runner, die es können, und erst nach allem anderen', async () => {
    const old = await readyVideo('ohne-streifen', false);
    // Jeder abgeschlossene Job stößt die Nachrüstung selbst an – danach wartet ein Job für das Video
    const { continueStoryboardBackfill } = await import('../src/services/storyboards.js');
    await continueStoryboardBackfill();
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const waiting = await db
      .select({ id: transcodeJobs.id })
      .from(transcodeJobs)
      .where(and(eq(transcodeJobs.videoId, old), eq(transcodeJobs.type, 'storyboard')))
      .all();
    expect(waiting).toHaveLength(1);
    // Solange einer wartet, kein zweiter Schub
    expect(await continueStoryboardBackfill()).toBe(0);

    // Ein normaler Upload kommt trotzdem zuerst dran
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie },
      payload: { channelId, filename: 'neu.mp4' },
    });
    const fresh = draft.json().id as string;
    const { markUploadComplete } = await import('../src/services/videos.js');
    const { createTranscodeJob } = await import('../src/services/transcodeJobs.js');
    await markUploadComplete(fresh, `videos/${fresh}/original.mp4`);
    await createTranscodeJob(fresh);

    // Ältere Runner (ohne capabilities) bekommen keinen Vorschaubild-Job
    const legacy = await claim();
    expect(legacy?.type).toBe('transcode');
    expect(legacy?.videoId).toBe(fresh);
    expect(await claim()).toBeNull();

    const job = await claim(['storyboard']);
    expect(job).toMatchObject({ type: 'storyboard', videoId: old });
    // Das Video bleibt dabei abspielbar
    const during = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${old}`,
      headers: { cookie },
    });
    expect(during.json().status).toBe('ready');

    await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${job!.id}/complete`,
      headers: runner(),
      payload: { durationSeconds: 120, isShort: false, storyboard: storyboard(2) },
    });
    const after = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${old}`,
      headers: { cookie },
    });
    expect(after.json().status).toBe('ready');
    expect(after.json().storyboard.url).toContain('storyboard-2.jpg');
  });

  it('ein endgültig gescheiterter Vorschaubild-Job lässt das Video in Ruhe und wird nicht wiederholt', async () => {
    const id = await readyVideo('kaputt', false);
    const { continueStoryboardBackfill } = await import('../src/services/storyboards.js');
    await continueStoryboardBackfill();
    for (let attempt = 0; attempt < 3; attempt++) {
      const job = await claim(['storyboard']);
      expect(job?.videoId).toBe(id);
      await app.inject({
        method: 'POST',
        url: `/api/v1/runner/jobs/${job!.id}/fail`,
        headers: runner(),
        payload: { error: 'ffmpeg kaputt' },
      });
    }
    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie },
    });
    expect(video.json().status).toBe('ready');
    expect(video.json().storyboard).toBeNull();
    // Gemerkt als „nicht möglich“: kein neuer Schub für dieses Video
    expect(await continueStoryboardBackfill()).toBe(0);
  });
});
