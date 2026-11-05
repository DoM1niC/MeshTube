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

/** Anfang einer MP4-Datei (ftyp-Box) plus Füllbytes – der Upload prüft nur den Container, nicht den Codec. */
function fakeMp4(extra: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(
    Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom'),
      Buffer.alloc(12),
      Buffer.from(extra),
    ]),
  );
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
    const payload = fakeMp4('dies-ist-kein-echtes-video-aber-egal');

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
    const payload = fakeMp4('0123456789abcdef');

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

  it('lehnt eine umbenannte Datei ab: Inhalt passt nicht zur Endung (415)', async () => {
    const videoId = await createDraft('urlaub.mp4');
    const payload = Buffer.from('Das ist eine Textdatei, die nur .mp4 heißt.');
    const create = await fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': String(payload.length),
        'upload-metadata': tusMetadata({ videoId, filename: 'urlaub.mp4' }),
        cookie,
      },
    });
    expect(create.status).toBe(201);
    const uploadUrl = new URL(create.headers.get('location')!, baseUrl).href;
    const patch = await fetch(uploadUrl, {
      method: 'PATCH',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-offset': '0',
        'content-type': 'application/offset+octet-stream',
        'accept-language': 'en',
        cookie,
      },
      body: payload,
    });
    expect(patch.status).toBe(415);
    const body = JSON.parse(await patch.text()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('CONTENT_MISMATCH');
    expect(body.error.message).toBe('The file is not a MP4 video (only the extension matches).');

    // Kein Original, kein Job: Der Entwurf wartet weiter auf die richtige Datei.
    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie },
    });
    expect(video.json().status).toBe('uploading');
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

describe('tus-Upload durch Kanal-Bearbeiter', () => {
  async function register(email: string, displayName: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'passwort123', displayName },
    });
    const userCookie = extractSessionCookie(res.headers['set-cookie']);
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: userCookie },
    });
    return { cookie: userCookie, handle: mine.json()[0].handle as string };
  }

  function startUpload(userCookie: string, videoId: string) {
    return fetch(`${baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: {
        'tus-resumable': '1.0.0',
        'upload-length': '10',
        'upload-metadata': tusMetadata({ videoId, filename: 'bearbeiter.mp4' }),
        cookie: userCookie,
      },
    });
  }

  it('wer den Entwurf anlegen darf, darf auch die Datei hochladen — Fremde nicht', async () => {
    const editor = await register('bearbeiter@test.de', 'Bearbeiterin');
    const stranger = await register('fremd-upload@test.de', 'Fremder');
    const added = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/editors`,
      headers: { cookie },
      payload: { handle: editor.handle },
    });
    expect(added.statusCode).toBe(200);

    // Entwurf im FREMDEN Kanal (Bearbeiter-Recht) — das ging schon vorher
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: editor.cookie },
      payload: { channelId, filename: 'bearbeiter.mp4' },
    });
    expect(draft.statusCode).toBe(201);
    const videoId = draft.json().id as string;

    // … und jetzt auch die Datei (vorher 403)
    expect((await startUpload(editor.cookie, videoId)).status).toBe(201);
    // Wer weder Inhaber noch Bearbeiter ist, bleibt draußen
    const otherDraft = await createDraft('fremd.mp4');
    expect((await startUpload(stranger.cookie, otherDraft)).status).toBe(403);
  });
});
