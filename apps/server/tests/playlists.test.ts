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
    expect(
      (list.json().items as Array<{ kind: string; video: { id: string } }>).map((v) => v.video.id),
    ).toContain(videoId);

    // Die WL-Liste taucht NICHT in der normalen Playlist-Übersicht auf
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/playlists/mine',
      headers: { cookie: ownerCookie },
    });
    expect(
      (mine.json() as Array<{ title: string }>).some((p) => p.title === 'Später ansehen'),
    ).toBe(false);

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

describe('Föderierte Einträge', () => {
  it('Remote-Video in „Später ansehen" (kind=remote)', async () => {
    const { db } = await import('../src/db/index.js');
    const { remoteActors, remoteVideos } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    const actorId = uuidv7();
    const rvId = uuidv7();
    await db.insert(remoteActors).values({
      id: actorId,
      uri: `https://remote.test/ap/channels/${actorId}`,
      type: 'Group',
      handle: `x@remote.test`,
      domain: 'remote.test',
      name: 'Remote X',
      inboxUrl: 'https://remote.test/inbox',
      createdAt: Date.now(),
    });
    await db.insert(remoteVideos).values({
      id: rvId,
      remoteActorId: actorId,
      uri: `https://remote.test/videos/${rvId}`,
      title: 'Remote-Testvideo',
      durationSeconds: 120,
      isShort: false,
      thumbnailUrl: 'https://remote.test/thumb.jpg',
      hlsUrl: 'https://remote.test/hls.m3u8',
      watchUrl: 'https://remote.test/w/1',
      publishedAt: Date.now(),
      createdAt: Date.now(),
    });

    const add = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists/watch-later/videos',
      headers: { cookie: ownerCookie },
      payload: { videoId: rvId, kind: 'remote' },
    });
    expect(add.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/playlists/watch-later',
      headers: { cookie: ownerCookie },
    });
    const items = list.json().items as Array<{
      kind: string;
      video: { id: string; title: string; watchUrl?: string };
    }>;
    const remote = items.find((i) => i.video.id === rvId);
    expect(remote?.kind).toBe('remote');
    expect(remote?.video.title).toBe('Remote-Testvideo');
  });

  it('verwaiste Remote-Einträge: itemCount/coverUrl robust + GC räumt auf', async () => {
    const { db } = await import('../src/db/index.js');
    const { remoteActors, remoteVideos, videos, playlistItems } =
      await import('../src/db/schema.js');
    const { eq, sql } = await import('drizzle-orm');
    const { uuidv7 } = await import('uuidv7');
    const { pruneOrphanedPlaylistItems } = await import('../src/services/playlists.js');

    // Lokalem Video ein Thumbnail geben (für coverUrl-Fallback-Prüfung)
    await db
      .update(videos)
      .set({ thumbnailPath: 'videos/waise/thumb.webp' })
      .where(eq(videos.id, videoId));

    const actorId = uuidv7();
    const rvId = uuidv7();
    await db.insert(remoteActors).values({
      id: actorId,
      uri: `https://remote.test/ap/channels/${actorId}`,
      type: 'Group',
      handle: `orphan@remote.test`,
      domain: 'remote.test',
      name: 'Remote Orphan',
      inboxUrl: 'https://remote.test/inbox',
      createdAt: Date.now(),
    });
    await db.insert(remoteVideos).values({
      id: rvId,
      remoteActorId: actorId,
      uri: `https://remote.test/videos/${rvId}`,
      title: 'Bald-gelöscht',
      durationSeconds: 90,
      isShort: false,
      thumbnailUrl: 'https://remote.test/orphan-thumb.jpg',
      hlsUrl: 'https://remote.test/hls.m3u8',
      watchUrl: 'https://remote.test/w/orphan',
      publishedAt: Date.now(),
      createdAt: Date.now(),
    });

    // Playlist mit Remote an Position 0 (Cover), lokal an Position 1
    const pl = await app.inject({
      method: 'POST',
      url: '/api/v1/playlists',
      headers: { cookie: ownerCookie },
      payload: { title: 'Waisen-Test', visibility: 'public' },
    });
    const plId = pl.json().id as string;
    await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${plId}/videos`,
      headers: { cookie: ownerCookie },
      payload: { videoId: rvId, kind: 'remote' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/playlists/${plId}/videos`,
      headers: { cookie: ownerCookie },
      payload: { videoId },
    });

    // Vorher: 2 Einträge, Cover = Remote-Thumbnail (Position 0). Als Owner
    // abrufen, damit die Sichtbarkeitsprüfung das lokale Video nicht filtert.
    const before = (
      await app.inject({
        method: 'GET',
        url: `/api/v1/playlists/${plId}`,
        headers: { cookie: ownerCookie },
      })
    ).json();
    expect(before.playlist.itemCount).toBe(2);
    expect(before.playlist.coverUrl).toBe('https://remote.test/orphan-thumb.jpg');

    // Remote-Video löschen (simuliert Federation-Delete/Unfollow/Watchdog) → Waise
    await db.delete(remoteVideos).where(eq(remoteVideos.id, rvId));

    // itemCount robust (1), Liste nur lokal, coverUrl fällt auf lokales Thumbnail zurück
    const after = (
      await app.inject({
        method: 'GET',
        url: `/api/v1/playlists/${plId}`,
        headers: { cookie: ownerCookie },
      })
    ).json();
    expect(after.playlist.itemCount).toBe(1);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].video.id).toBe(videoId);
    expect(after.playlist.coverUrl).toContain('thumb.webp');

    // Rohzeilen: Waise physisch noch da (2), nach GC entfernt (1)
    const rawBefore = await db
      .select({ c: sql<number>`count(*)` })
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, plId))
      .get();
    expect(rawBefore?.c).toBe(2);
    await pruneOrphanedPlaylistItems();
    const rawAfter = await db
      .select({ c: sql<number>`count(*)` })
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, plId))
      .get();
    expect(rawAfter?.c).toBe(1);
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
