import { mkdir, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Kleine Vorschaubild-Varianten (?w=320|640, services/thumbVariants.ts):
// passende Breite, gleicher Zugriffsschutz wie das Original, Rückfall aufs
// Original, Neuerzeugung nach einem neuen Standbild.

let app: FastifyInstance;
let ownerCookie: string;
let channelId: string;

async function createVideo(visibility: string, title: string): Promise<string> {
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
  await db
    .update(videos)
    .set({
      status: 'ready',
      hlsPath: `videos/${id}/hls/master.m3u8`,
      thumbnailPath: `videos/${id}/thumbs/thumb-1.webp`,
    })
    .where(eq(videos.id, id));
  return id;
}

/** Echtes WebP-Standbild in Runner-Größe (1280 × 720) */
async function writeThumb(id: string, color = '#3366cc'): Promise<string> {
  const abs = path.join(process.env.MEDIA_DIR!, 'videos', id, 'thumbs', 'thumb-1.webp');
  await mkdir(path.dirname(abs), { recursive: true });
  await sharp({ create: { width: 1280, height: 720, channels: 3, background: color } })
    .webp()
    .toFile(abs);
  return abs;
}

async function imageWidth(body: Buffer): Promise<number | undefined> {
  return (await sharp(body).metadata()).width;
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'thumb-owner@test.de', password: 'passwort123', displayName: 'Owner' },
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

describe('Vorschaubild-Varianten', () => {
  it('liefert die angefragte Breite, öffentlich immutable', async () => {
    const id = await createVideo('public', 'variante');
    await writeThumb(id);
    const url = `/media/videos/${id}/thumbs/thumb-1.webp`;

    const original = await app.inject({ method: 'GET', url });
    const small = await app.inject({ method: 'GET', url: `${url}?w=320` });
    expect(small.statusCode).toBe(200);
    expect(small.headers['content-type']).toBe('image/webp');
    expect(small.headers['cache-control']).toContain('immutable');
    expect(await imageWidth(small.rawPayload)).toBe(320);
    expect(small.rawPayload.length).toBeLessThan(original.rawPayload.length);
    expect(
      await imageWidth((await app.inject({ method: 'GET', url: `${url}?w=640` })).rawPayload),
    ).toBe(640);
  });

  it('unbekannte Breite → Original (keine beliebigen Größen auf Zuruf)', async () => {
    const id = await createVideo('public', 'breite');
    await writeThumb(id);
    const res = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/thumbs/thumb-1.webp?w=500`,
    });
    expect(res.statusCode).toBe(200);
    expect(await imageWidth(res.rawPayload)).toBe(1280);
  });

  it('privates Video: auch die Variante nur für Berechtigte', async () => {
    const id = await createVideo('private', 'privat');
    await writeThumb(id);
    const url = `/media/videos/${id}/thumbs/thumb-1.webp?w=320`;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    const owner = await app.inject({ method: 'GET', url, headers: { cookie: ownerCookie } });
    expect(owner.statusCode).toBe(200);
    expect(owner.headers['cache-control']).toContain('private');
    expect(await imageWidth(owner.rawPayload)).toBe(320);
  });

  it('neues Standbild unter demselben Namen → Variante wird neu erzeugt', async () => {
    const id = await createVideo('public', 'neu');
    const abs = await writeThumb(id, '#ff0000');
    const url = `/media/videos/${id}/thumbs/thumb-1.webp?w=320`;
    const first = await app.inject({ method: 'GET', url });
    const firstPixel = (await sharp(first.rawPayload).raw().toBuffer())[0];

    // Neuer Schnitt: gleicher Dateiname, neuer Inhalt, jüngere Änderungszeit
    await writeThumb(id, '#0000ff');
    const later = new Date(Date.now() + 5000);
    await utimes(abs, later, later);
    const second = await app.inject({ method: 'GET', url });
    const secondPixel = (await sharp(second.rawPayload).raw().toBuffer())[0];
    expect(firstPixel).toBeGreaterThan(200); // rot
    expect(secondPixel).toBeLessThan(50); // jetzt blau
    expect((await stat(abs.replace(/\.webp$/, '.w320.webp'))).isFile()).toBe(true);
  });

  it('andere Medien (HLS, Avatare) bleiben unberührt', async () => {
    const id = await createVideo('public', 'hls');
    const abs = path.join(process.env.MEDIA_DIR!, 'videos', id, 'hls', 'master.m3u8');
    await mkdir(path.dirname(abs), { recursive: true });
    await (await import('node:fs/promises')).writeFile(abs, '#EXTM3U\n');
    const res = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8?w=320`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('#EXTM3U\n');
  });
});
