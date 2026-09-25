import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// „Weitere Videos" zu einem föderierten Video (Remote-Seite): dieselben Filter
// wie lokal, föderierte und lokale Einträge gemischt, Videos und Shorts getrennt.

type Item = { id: string; isShort: boolean; remote?: boolean; publishedAt: number | null };

let app: FastifyInstance;
let cookie: string;
let userId: string;
let localVideo: string;
let localShort: string;
const r: Record<string, string> = {};
let actorA: string;
let actorB: string;

async function localPublic(title: string, isShort: boolean, publishedAt: number) {
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  const channelId = mine.json()[0].id as string;
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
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
      isShort,
      publishedAt,
      durationSeconds: isShort ? 30 : 600,
      hlsPath: `videos/${id}/hls/master.m3u8`,
    })
    .where(eq(videos.id, id));
  return id;
}

async function remoteActor(name: string) {
  const { db } = await import('../src/db/index.js');
  const { remoteActors } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const id = uuidv7();
  await db.insert(remoteActors).values({
    id,
    uri: `https://peertube.test/video-channels/${id}`,
    type: 'Group',
    handle: `${name.toLowerCase()}@peertube.test`,
    domain: 'peertube.test',
    name,
    inboxUrl: 'https://peertube.test/inbox',
    createdAt: Date.now(),
  });
  return id;
}

async function remoteVideo(
  actorId: string,
  title: string,
  opts: { isShort?: boolean; hls?: boolean; publishedAt: number },
) {
  const { db } = await import('../src/db/index.js');
  const { remoteVideos } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const id = uuidv7();
  await db.insert(remoteVideos).values({
    id,
    remoteActorId: actorId,
    uri: `https://peertube.test/videos/watch/${id}`,
    title,
    durationSeconds: opts.isShort ? 30 : 900,
    isShort: opts.isShort ?? false,
    thumbnailUrl: 'https://peertube.test/thumb.jpg',
    hlsUrl: opts.hls === false ? null : `https://peertube.test/hls/${id}/master.m3u8`,
    watchUrl: `https://peertube.test/w/${id}`,
    publishedAt: opts.publishedAt,
    createdAt: Date.now(),
  });
  return id;
}

async function related(id: string, filter?: string, withCookie = true) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/subscriptions/remote-videos/${id}/related${filter ? `?filter=${filter}` : ''}`,
    headers: withCookie ? { cookie } : {},
  });
  expect(res.statusCode).toBe(200);
  const items = res.json().items as Item[];
  return {
    ids: items.map((i) => i.id),
    videos: items.filter((i) => !i.isShort),
    shorts: items.filter((i) => i.isShort),
    items,
  };
}

beforeAll(async () => {
  app = await createTestApp();
  await app.ready();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'remote-related@example.com',
      password: 'passwort123',
      displayName: 'Zuschauer',
    },
  });
  userId = reg.json().id as string;
  cookie = extractSessionCookie(reg.headers['set-cookie']);

  const now = Date.now();
  localVideo = await localPublic('Lokales Video', false, now - 3500);
  localShort = await localPublic('Lokaler Short', true, now - 2500);
  actorA = await remoteActor('KanalA');
  actorB = await remoteActor('KanalB');
  r.a1 = await remoteVideo(actorA, 'A1 (Ausgangsvideo)', { publishedAt: now - 5000 });
  r.a2 = await remoteVideo(actorA, 'A2', { publishedAt: now - 4000 });
  r.a3 = await remoteVideo(actorA, 'A3 Short', { isShort: true, publishedAt: now - 3000 });
  r.a4 = await remoteVideo(actorA, 'A4 ohne Stream', { hls: false, publishedAt: now - 2000 });
  r.b1 = await remoteVideo(actorB, 'B1', { publishedAt: now - 1000 });
  r.b2 = await remoteVideo(actorB, 'B2 Short', { isShort: true, publishedAt: now - 500 });
});

afterAll(async () => {
  await app.close();
});

describe('Weitere Videos zu föderierten Videos', () => {
  it('„Von Kanal": die anderen Videos des föderierten Kanals — ohne sich selbst und ohne Stream-lose', async () => {
    const res = await related(r.a1!, 'kanal');
    expect(res.videos.map((v) => v.id)).toEqual([r.a2]);
    expect(res.shorts.map((v) => v.id)).toEqual([r.a3]);
    expect(res.items.every((v) => v.remote === true)).toBe(true);
  });

  it('„Alle": gleicher Kanal zuerst, dann föderiert und lokal gemischt; Shorts getrennt', async () => {
    const res = await related(r.a1!);
    expect(res.videos[0]!.id).toBe(r.a2);
    expect(res.videos.map((v) => v.id)).toEqual(expect.arrayContaining([r.b1, localVideo]));
    expect(res.shorts.map((v) => v.id)).toEqual(expect.arrayContaining([r.a3, r.b2, localShort]));
    expect(res.ids).not.toContain(r.a1);
    expect(res.ids).not.toContain(r.a4);
    // Lokale Einträge ohne remote-Flag (die Seite verlinkt sie auf /watch)
    expect(res.items.find((v) => v.id === localVideo)!.remote).toBeFalsy();
    expect(res.items.find((v) => v.id === r.b1)!.remote).toBe(true);
  });

  it('„Neu": föderiert und lokal gemischt, neueste zuerst', async () => {
    const res = await related(r.a1!, 'neu');
    expect(res.videos.map((v) => v.id)).toEqual([r.b1, localVideo, r.a2]);
    const times = res.shorts.map((v) => v.publishedAt ?? 0);
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });

  it('gesperrte föderierte Kanäle tauchen nicht auf', async () => {
    const { db } = await import('../src/db/index.js');
    const { channelBlocks } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    await db
      .insert(channelBlocks)
      .values({ id: uuidv7(), userId, remoteActorId: actorB, createdAt: Date.now() });
    const res = await related(r.a1!);
    expect(res.ids).not.toContain(r.b1);
    expect(res.ids).not.toContain(r.b2);
    // Gäste haben keine Sperrliste
    const guest = await related(r.a1!, undefined, false);
    expect(guest.ids).toContain(r.b1);
  });

  it('unbekanntes föderiertes Video: leere Liste', async () => {
    const res = await related('gibt-es-nicht');
    expect(res.items).toEqual([]);
  });
});
