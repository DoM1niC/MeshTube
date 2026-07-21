import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string; // erster Nutzer = Admin
let otherCookie: string;
let channelId: string;
let videoId: string;
let runnerAuth: { authorization: string };

async function makeReadyVideoWithOriginal(title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      visibility: 'public',
      publishedAt: Date.now(),
      durationSeconds: 60,
      hlsPath: `videos/${id}/hls/master.m3u8`,
      originalPath: `videos/${id}/original.mp4`,
    })
    .where(eq(videos.id, id));
  // Dummy-Original ins Test-MEDIA_DIR (für den Runner-Download)
  const abs = path.join(process.env.MEDIA_DIR!, 'videos', id, 'original.mp4');
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, 'fake-mp4-bytes');
  return id;
}

async function dbVideo(id: string) {
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  return (await db.select().from(videos).where(eq(videos.id, id)).get())!;
}

async function claim() {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/runner/jobs/claim',
    headers: runnerAuth,
  });
  expect(res.statusCode).toBe(200);
  return res.json().job as {
    id: string;
    videoId: string;
    type: string;
    originalFilename: string;
    editSpec: {
      kind: string;
      startSeconds: number;
      endSeconds: number;
      cropX?: number;
      sourceVideoId?: string;
    } | null;
  } | null;
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'edit-owner@test.de', password: 'passwort123', displayName: 'Cutter' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'edit-other@test.de', password: 'passwort123', displayName: 'Fremd' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id;
  videoId = await makeReadyVideoWithOriginal('Langes Video');

  // Runner registrieren (Admin) — Klartext-Token nur in dieser Antwort
  const runner = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/runners',
    headers: { cookie: ownerCookie },
    payload: { name: 'Test-Runner' },
  });
  runnerAuth = { authorization: `Bearer ${runner.json().token}` };
});

afterAll(async () => {
  await app.close();
});

describe('Video zuschneiden (Trim)', () => {
  it('validiert Bereich, Besitz und Zustand', async () => {
    const outOfRange = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 0, endSeconds: 120 },
    });
    expect(outOfRange.statusCode).toBe(400);

    const foreign = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: otherCookie },
      payload: { startSeconds: 2, endSeconds: 10 },
    });
    expect([403, 404]).toContain(foreign.statusCode);

    const tooShort = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 2, endSeconds: 2.2 },
    });
    expect(tooShort.statusCode).toBe(400);
  });

  it('legt den Edit-Job an und der Runner-Flow ersetzt das Material', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 2, endSeconds: 6 },
    });
    expect(res.statusCode).toBe(202);
    expect((await dbVideo(videoId)).status).toBe('queued');

    // Doppelter Auftrag, solange einer offen ist → 409
    const dup = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 1, endSeconds: 5 },
    });
    expect(dup.statusCode).toBe(409);

    // Runner claimt: editSpec kommt mit
    const job = await claim();
    expect(job).not.toBeNull();
    expect(job!.type).toBe('edit');
    expect(job!.videoId).toBe(videoId);
    expect(job!.editSpec).toMatchObject({ kind: 'trim', startSeconds: 2, endSeconds: 6 });

    // Original ist abrufbar
    const original = await app.inject({
      method: 'GET',
      url: `/api/v1/runner/jobs/${job!.id}/original`,
      headers: runnerAuth,
    });
    expect(original.statusCode).toBe(200);

    // Complete mit neuem Original → Video wieder ready, Dauer aktualisiert
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${job!.id}/complete`,
      headers: runnerAuth,
      payload: { durationSeconds: 4, isShort: true, originalExt: 'mp4' },
    });
    expect(complete.statusCode).toBe(200);
    const after = await dbVideo(videoId);
    expect(after.status).toBe('ready');
    expect(after.durationSeconds).toBe(4);
    expect(after.originalPath).toBe(`videos/${videoId}/original.mp4`);
    // Größe des NEUEN Originals wird neu erfasst (Basis für die föderierte
    // web-video-`size`) — hier die 14-Byte-Dummy-Datei aus dem Test-Setup.
    expect(after.originalSizeBytes).toBe(14);
    // shortPreference 'auto': 4 s ⇒ Short — die Einstufung folgt der Dauer-Regel
    expect(after.isShort).toBe(true);
  });

  it('endgültig gescheiterter Trim lässt das Video abspielbar (ready)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/trim`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 0, endSeconds: 3 },
    });
    expect(res.statusCode).toBe(202);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const job = await claim();
      expect(job).not.toBeNull();
      const fail = await app.inject({
        method: 'POST',
        url: `/api/v1/runner/jobs/${job!.id}/fail`,
        headers: runnerAuth,
        payload: { error: `Versuch ${attempt} kaputt` },
      });
      expect(fail.statusCode).toBe(200);
    }
    expect((await dbVideo(videoId)).status).toBe('ready');
  });
});

describe('Short aus Video (Clip)', () => {
  let clipId: string;
  let sourceId: string;

  beforeAll(async () => {
    // frisches Quellvideo — das erste wurde vom Trim-Test auf 4 s gekürzt
    sourceId = await makeReadyVideoWithOriginal('Clip Quelle');
  });

  it('legt ein neues privates Short an und der Runner schneidet die Quelle', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${sourceId}/clip`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 1, endSeconds: 9, cropX: 0.25, title: 'Bester Moment' },
    });
    expect(res.statusCode).toBe(201);
    const clip = res.json();
    clipId = clip.id;
    expect(clip.title).toBe('Bester Moment');
    expect(clip.visibility).toBe('private');
    expect(clip.shortPreference).toBe('short');

    const job = await claim();
    expect(job).not.toBeNull();
    expect(job!.videoId).toBe(clipId);
    expect(job!.editSpec).toMatchObject({
      kind: 'clip',
      cropX: 0.25,
      sourceVideoId: sourceId,
    });
    // Original-Download liefert die QUELLE (das Short selbst hat noch keins)
    const original = await app.inject({
      method: 'GET',
      url: `/api/v1/runner/jobs/${job!.id}/original`,
      headers: runnerAuth,
    });
    expect(original.statusCode).toBe(200);
    expect(original.body).toBe('fake-mp4-bytes');

    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${job!.id}/complete`,
      headers: runnerAuth,
      payload: { durationSeconds: 8, isShort: true, originalExt: 'mp4' },
    });
    expect(complete.statusCode).toBe(200);
    const after = await dbVideo(clipId);
    expect(after.status).toBe('ready');
    expect(after.isShort).toBe(true);
    expect(after.originalPath).toBe(`videos/${clipId}/original.mp4`);
    // bleibt privat, bis der Nutzer es veröffentlicht
    expect(after.visibility).toBe('private');
  });

  it('lehnt Clips über der Short-Grenze ab', async () => {
    // langes Quellvideo (240 s): Bereich gültig, aber über shortMaxSeconds (180)
    const longId = await makeReadyVideoWithOriginal('Sehr lange Quelle');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ durationSeconds: 240 }).where(eq(videos.id, longId));
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${longId}/clip`,
      headers: { cookie: ownerCookie },
      payload: { startSeconds: 0, endSeconds: 200 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('CLIP_TOO_LONG');
  });
});
