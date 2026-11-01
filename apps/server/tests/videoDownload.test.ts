import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Herunterladen des Originals: Fremde nur bei Instanz- UND Uploader-Schalter,
// der Kanal-Inhaber immer — das Flag `downloadable` (danach blendet die App den
// Menüeintrag ein) und die Download-Route müssen dieselbe Antwort geben.

let app: FastifyInstance;
let ownerCookie: string;
let otherCookie: string;
let channelId: string;

async function createVideo(title: string, opts: { original: boolean }): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${id}`,
    headers: { cookie: ownerCookie },
    payload: { visibility: 'public' },
  });
  const originalPath = opts.original ? `videos/${id}/original.mp4` : null;
  if (originalPath) {
    const abs = path.join(process.env.MEDIA_DIR!, originalPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, 'video');
  }
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', hlsPath: `videos/${id}/hls/master.m3u8`, originalPath })
    .where(eq(videos.id, id));
  return id;
}

async function setVideoDownload(id: string, downloadEnabled: boolean): Promise<void> {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${id}`,
    headers: { cookie: ownerCookie },
    payload: { downloadEnabled },
  });
  expect(res.statusCode).toBe(200);
}

async function setInstanceDownloads(downloadsEnabled: boolean): Promise<void> {
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/v1/admin/settings',
    headers: { cookie: ownerCookie },
    payload: { downloadsEnabled },
  });
  expect(res.statusCode).toBe(200);
}

/** downloadable-Flag + Statuscode der Download-Route für einen Betrachter (null = Gast). */
async function probe(id: string, cookie: string | null): Promise<[boolean, number]> {
  const headers = cookie ? { cookie } : undefined;
  const video = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}`, headers });
  const download = await app.inject({
    method: 'GET',
    url: `/api/v1/videos/${id}/download`,
    headers,
  });
  return [video.json().downloadable as boolean, download.statusCode];
}

beforeAll(async () => {
  app = await createTestApp();
  // Erster Nutzer = Admin; das ist hier egal, die Regel fragt nach dem Kanal-Inhaber.
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'dl-owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'dl-other@test.de', password: 'passwort123', displayName: 'Other' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Video-Download', () => {
  it('beide Schalter an: alle dürfen', async () => {
    const id = await createVideo('beide-an', { original: true });
    await setVideoDownload(id, true);
    expect(await probe(id, null)).toEqual([true, 200]);
    expect(await probe(id, otherCookie)).toEqual([true, 200]);
    expect(await probe(id, ownerCookie)).toEqual([true, 200]);
  });

  it('Uploader-Schalter aus: nur der Inhaber', async () => {
    const id = await createVideo('video-aus', { original: true });
    await setVideoDownload(id, false);
    expect(await probe(id, null)).toEqual([false, 403]);
    expect(await probe(id, otherCookie)).toEqual([false, 403]);
    expect(await probe(id, ownerCookie)).toEqual([true, 200]);
  });

  it('Instanz-Schalter aus: nur der Inhaber', async () => {
    const id = await createVideo('instanz-aus', { original: true });
    await setVideoDownload(id, true);
    await setInstanceDownloads(false);
    try {
      expect(await probe(id, otherCookie)).toEqual([false, 403]);
      expect(await probe(id, ownerCookie)).toEqual([true, 200]);
    } finally {
      await setInstanceDownloads(true);
    }
  });

  it('ohne Original: auch der Inhaber nicht', async () => {
    const id = await createVideo('ohne-original', { original: false });
    await setVideoDownload(id, true);
    expect(await probe(id, ownerCookie)).toEqual([false, 404]);
  });
});
