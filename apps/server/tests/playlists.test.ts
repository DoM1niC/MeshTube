import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let strangerCookie: string;
let videoId: string;

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'listen@test.de', password: 'passwort123', displayName: 'Listenmacher' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const stranger = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'fremd@test.de', password: 'passwort123', displayName: 'Fremd' },
  });
  strangerCookie = extractSessionCookie(stranger.headers['set-cookie']);

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId: mine.json()[0].id, filename: 'listenvideo.mp4', title: 'Listenvideo' },
  });
  videoId = draft.json().id;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now() })
    .where(eq(videos.id, videoId));
});

afterAll(async () => {
  await app.close();
});

describe('Playlists', () => {
  let privateId: string;
  let publicId: string;

  it('erstellt Playlists (Default privat) und listet sie mit enthält-Flag', async () => {
    const priv = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists',
      headers: { cookie: ownerCookie },
      payload: { title: 'Meine geheime Liste' },
    });
    expect(priv.statusCode).toBe(201);
    expect(priv.json().visibility).toBe('private');
    privateId = priv.json().id;

    const pub = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists',
      headers: { cookie: ownerCookie },
      payload: { title: 'Beste Videos', visibility: 'public' },
    });
    publicId = pub.json().id;

    await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${publicId}/videos`,
      headers: { cookie: ownerCookie },
      payload: { videoId },
    });

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/playlists/mine?videoId=${videoId}`,
      headers: { cookie: ownerCookie },
    });
    const entries = list.json();
    expect(entries).toHaveLength(2);
    expect(entries.find((p: { id: string }) => p.id === publicId).containsVideo).toBe(true);
    expect(entries.find((p: { id: string }) => p.id === privateId).containsVideo).toBe(false);
    expect(entries.find((p: { id: string }) => p.id === publicId).itemCount).toBe(1);
  });

  it('Sichtbarkeit: privat → 404 für Fremde, public/unlisted abrufbar', async () => {
    const strangerPrivate = await app.inject({
      method: 'GET',
      url: `/api/v1/playlists/${privateId}`,
      headers: { cookie: strangerCookie },
    });
    expect(strangerPrivate.statusCode).toBe(404);

    const anonPublic = await app.inject({ method: 'GET', url: `/api/v1/playlists/${publicId}` });
    expect(anonPublic.statusCode).toBe(200);
    expect(anonPublic.json().playlist.title).toBe('Beste Videos');
    expect(anonPublic.json().items).toHaveLength(1);
    expect(anonPublic.json().playlist.isOwner).toBe(false);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/playlists/${privateId}`,
      headers: { cookie: ownerCookie },
      payload: { visibility: 'unlisted' },
    });
    const anonUnlisted = await app.inject({
      method: 'GET',
      url: `/api/v1/playlists/${privateId}`,
    });
    expect(anonUnlisted.statusCode).toBe(200);
  });

  it('nur der Owner darf Videos hinzufügen/entfernen und löschen', async () => {
    const foreignAdd = await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${publicId}/videos`,
      headers: { cookie: strangerCookie },
      payload: { videoId },
    });
    expect(foreignAdd.statusCode).toBe(403);

    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/v1/playlists/${publicId}/videos/${videoId}`,
      headers: { cookie: ownerCookie },
    });
    expect(remove.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: `/api/v1/playlists/${publicId}` });
    expect(after.json().items).toHaveLength(0);

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/playlists/${publicId}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(200);
    const gone = await app.inject({ method: 'GET', url: `/api/v1/playlists/${publicId}` });
    expect(gone.statusCode).toBe(404);
  });

  it('private Videos anderer erscheinen für Fremde nicht in öffentlichen Playlists', async () => {
    // Owner macht sein Video privat, Playlist bleibt öffentlich
    const pl = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists',
      headers: { cookie: ownerCookie },
      payload: { title: 'Mit privatem Video', visibility: 'public' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${pl.json().id}/videos`,
      headers: { cookie: ownerCookie },
      payload: { videoId },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: ownerCookie },
      payload: { visibility: 'private' },
    });

    const anon = await app.inject({ method: 'GET', url: `/api/v1/playlists/${pl.json().id}` });
    expect(anon.json().items).toHaveLength(0);
    const asOwner = await app.inject({
      method: 'GET',
      url: `/api/v1/playlists/${pl.json().id}`,
      headers: { cookie: ownerCookie },
    });
    expect(asOwner.json().items).toHaveLength(1);
  });
});

describe('Später ansehen', () => {
  it('hinzufügen/listen/entfernen; nicht in /playlists/mine sichtbar', async () => {
    const add = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists/watch-later/videos',
      headers: { cookie: ownerCookie },
      payload: { videoId },
    });
    expect(add.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/playlists/watch-later',
      headers: { cookie: ownerCookie },
    });
    expect(list.statusCode).toBe(200);
    expect((list.json().items as Array<{ id: string }>).map((v) => v.id)).toContain(videoId);

    // Die WL-Liste taucht NICHT in der normalen Playlist-Übersicht auf
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/playlists/mine',
      headers: { cookie: ownerCookie },
    });
    expect((mine.json() as Array<{ title: string }>).some((p) => p.title === 'Später ansehen')).toBe(
      false,
    );

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/playlists/watch-later/videos/${videoId}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(200);
    const empty = await app.inject({
      method: 'GET',
      url: '/api/v1/playlists/watch-later',
      headers: { cookie: ownerCookie },
    });
    expect(empty.json().items).toHaveLength(0);
  });

  it('erfordert Login', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists/watch-later/videos',
      payload: { videoId },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('oEmbed', () => {
  it('liefert type=video + iframe-HTML für eine /watch-URL', async () => {
    // Video wieder öffentlich + einbettbar machen (ein früherer Test setzt es privat)
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({
        status: 'ready',
        visibility: 'public',
        publishedAt: Date.now(),
        hlsPath: `videos/${videoId}/hls/master.m3u8`,
      })
      .where(eq(videos.id, videoId));

    const url = `https://test.local/watch/${videoId}`;
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?format=json&url=${encodeURIComponent(url)}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.type).toBe('video');
    expect(body.version).toBe('1.0');
    expect(body.html).toContain('<iframe');
    expect(body.html).toContain(`/embed/${videoId}`);
  });

  it('404 für eine Nicht-watch-URL', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?url=${encodeURIComponent('https://test.local/channel/@foo')}`,
    });
    expect(res.statusCode).toBe(404);
  });
});
