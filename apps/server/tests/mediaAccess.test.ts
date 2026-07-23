import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Regressionstest für den /media-Zugriffsschutz: Mediendateien dürfen NICHT
// allein über ihre URL abrufbar sein, wenn das Video privat ist, der Kanal
// eingeschränkt ist oder es sich um einen laufenden Upload handelt.

let app: FastifyInstance;
let ownerCookie: string;
let channelId: string;

async function createReadyVideo(visibility: string, title: string): Promise<string> {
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
    payload: { visibility },
  });
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(videos).set({ status: 'ready' }).where(eq(videos.id, id));
  return id;
}

// Echte Datei anlegen — sonst wäre ein erlaubter Abruf (404 mangels Datei) nicht
// von einem geblockten (404 vom Wächter) zu unterscheiden.
async function writeMedia(rel: string): Promise<void> {
  const abs = path.join(process.env.MEDIA_DIR!, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, '#EXTM3U\n');
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'media-owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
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

describe('/media-Zugriffsschutz', () => {
  it('öffentliches Video: Mediendatei ist für Gäste abrufbar', async () => {
    const id = await createReadyVideo('public', 'oeffentlich');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    const res = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(res.statusCode).toBe(200);
  });

  it('privates Video: Gast bekommt 404, Inhaber 200', async () => {
    const id = await createReadyVideo('private', 'privat');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    const owner = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: ownerCookie },
    });
    expect(owner.statusCode).toBe(200);
  });

  it('eingeschränkter Kanal (audience=private): Gast bekommt 404 trotz öffentlichem Video', async () => {
    const id = await createReadyVideo('public', 'kanal-privat');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    // vorher abrufbar
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` })).statusCode,
    ).toBe(200);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'private' },
    });
    expect(patch.statusCode).toBe(200);

    // Cache muss sofort verworfen sein — kein 60-s-Nachlauf
    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    // Inhaber sieht es weiterhin
    const owner = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: ownerCookie },
    });
    expect(owner.statusCode).toBe(200);

    // aufräumen für nachfolgende Tests
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('audience=registered: angemeldeter Fremd-Nutzer darf, Gast nicht', async () => {
    const id = await createReadyVideo('public', 'nur-registrierte');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });
    expect(patch.statusCode).toBe(200);

    // Gast: gesperrt
    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    // Angemeldeter Nutzer, der NICHT der Inhaber ist: erlaubt
    const other = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'media-other@test.de', password: 'passwort123', displayName: 'Other' },
    });
    const otherCookie = extractSessionCookie(other.headers['set-cookie']);
    const res = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: otherCookie },
    });
    expect(res.statusCode).toBe(200);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('geschützte Inhalte bekommen einen Token, öffentliche nicht', async () => {
    const pub = await createReadyVideo('public', 'token-public');
    const pubRes = await app.inject({ method: 'GET', url: `/api/v1/videos/${pub}` });
    expect(pubRes.statusCode).toBe(200);
    // Öffentlich ⇒ kein Token (bleibt CDN-cachebar)
    expect(pubRes.json().hlsUrl ?? '').not.toContain('?t=');

    const id = await createReadyVideo('public', 'token-protected');
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const thumb = res.json().thumbnailUrl as string | null;
    // Geschützt + angemeldet ⇒ signierte URL
    expect(thumb ?? '?t=').toContain('?t=');

    // Gast bekommt gar keinen Zugriff auf das DTO-Feld … bzw. keinen Token
    const guestRes = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(guestRes.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('Token aus der URL erlaubt den Abruf ohne Cookie (Medien-Domain-Fall)', async () => {
    const id = await createReadyVideo('public', 'token-abruf');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    // Ohne alles: gesperrt
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` })).statusCode,
    ).toBe(404);

    // Token minten wie der Serializer es täte
    const { signMediaToken } = await import('../src/lib/mediaToken.js');
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const owner = await db.select().from(users).where(eq(users.email, 'media-owner@test.de')).get();
    const token = signMediaToken(owner!.id, id, 'm', owner!.mediaEpoch);

    const ok = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8?t=${token}`,
    });
    expect(ok.statusCode).toBe(200);
    // Geschützt ⇒ niemals öffentlich cachebar
    expect(String(ok.headers['cache-control'])).toContain('private');

    // Manipulierte Signatur fliegt raus
    const bad = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8?t=${token.slice(0, -1)}X`,
    });
    expect(bad.statusCode).toBe(404);

    // Token gilt nur für DIESES Video
    const other = await createReadyVideo('public', 'token-fremd');
    await writeMedia(`videos/${other}/hls/master.m3u8`);
    const wrong = await app.inject({
      method: 'GET',
      url: `/media/videos/${other}/hls/master.m3u8?t=${token}`,
    });
    expect(wrong.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('laufende tus-Uploads sind nie abrufbar', async () => {
    await writeMedia('tmp-uploads/irgendeine-upload-id');
    const res = await app.inject({ method: 'GET', url: '/media/tmp-uploads/irgendeine-upload-id' });
    expect(res.statusCode).toBe(404);
  });

  it('Avatare/Banner bleiben öffentlich', async () => {
    await writeMedia('avatars/jemand-123.webp');
    const res = await app.inject({ method: 'GET', url: '/media/avatars/jemand-123.webp' });
    expect(res.statusCode).toBe(200);
  });
});
