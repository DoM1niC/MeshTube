import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let baseUrl: string;
let cookie: string;
let channelId: string;

function tusMetadata(pairs: Record<string, string>): string {
  return Object.entries(pairs)
    .map(([k, v]) => `${k} ${Buffer.from(v).toString('base64')}`)
    .join(',');
}

async function createDraft(filename: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/videos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ channelId, filename }),
  });
  return ((await res.json()) as { id: string }).id;
}

beforeAll(async () => {
  app = await createTestApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'upload@test.de', password: 'passwort123', displayName: 'Uploader' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
});

describe('tus-Upload', () => {
  it('lädt eine Datei hoch und setzt das Video auf queued', async () => {
    const videoId = await createDraft('test.mp4');
    const payload = Buffer.from('dies-ist-kein-echtes-video-aber-egal');

    // 1. Upload anlegen
    const create = await fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': String(payload.length),
        'upload-metadata': tusMetadata({ videoId, filename: 'test.mp4' }),
        cookie,
      },
    });
    expect(create.status).toBe(201);
    const location = create.headers.get('location')!;
    expect(location).toBeTruthy();
    const uploadUrl = new URL(location, baseUrl).href;

    // 2. Bytes hochladen
    const patch = await fetch(uploadUrl, {
      method: 'PATCH',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-offset': '0',
        'content-type': 'application/offset+octet-stream',
        cookie,
      },
      body: payload,
    });
    expect(patch.status).toBe(204);
    expect(patch.headers.get('upload-offset')).toBe(String(payload.length));

    // 3. Video steht jetzt auf queued
    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie },
    });
    expect(video.json().status).toBe('queued');
  });

  it('unterstützt Fortsetzen: HEAD liefert den Offset', async () => {
    const videoId = await createDraft('resume.mp4');
    const payload = Buffer.from('0123456789abcdef');

    const create = await fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': String(payload.length),
        'upload-metadata': tusMetadata({ videoId, filename: 'resume.mp4' }),
        cookie,
      },
    });
    const uploadUrl = new URL(create.headers.get('location')!, baseUrl).href;

    // Nur die erste Hälfte hochladen (Abbruch simulieren)
    await fetch(uploadUrl, {
      method: 'PATCH',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-offset': '0',
        'content-type': 'application/offset+octet-stream',
        cookie,
      },
      body: payload.subarray(0, 8),
    });

    const head = await fetch(uploadUrl, {
      method: 'HEAD',
      headers: { 'tus-resumable': '1.0.0', cookie },
    });
    expect(head.headers.get('upload-offset')).toBe('8');

    // Rest hochladen
    const rest = await fetch(uploadUrl, {
      method: 'PATCH',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-offset': '8',
        'content-type': 'application/offset+octet-stream',
        cookie,
      },
      body: payload.subarray(8),
    });
    expect(rest.status).toBe(204);

    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie },
    });
    expect(video.json().status).toBe('queued');
  });

  it('lehnt nicht erlaubte Dateiformate ab (415)', async () => {
    const videoId = await createDraft('malware.exe');
    const create = await fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': '10',
        'upload-metadata': tusMetadata({ videoId, filename: 'malware.exe' }),
        cookie,
      },
    });
    expect(create.status).toBe(415);
  });

  it('lehnt anonyme Uploads ab (401)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': '10',
        'upload-metadata': tusMetadata({ videoId: 'egal', filename: 'a.mp4' }),
      },
    });
    expect(res.status).toBe(401);
  });
});
