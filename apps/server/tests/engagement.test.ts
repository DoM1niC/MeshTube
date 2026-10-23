import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let viewerCookie: string;
let videoId: string;

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const viewer = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'viewer@test.de', password: 'passwort123', displayName: 'Viewer' },
  });
  viewerCookie = extractSessionCookie(viewer.headers['set-cookie']);

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  const channelId = mine.json()[0].id;
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: 'kommentar-video.mp4', title: 'Kommentar-Video' },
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

describe('Likes / Dislikes', () => {
  it('like → dislike → toggle-off pflegt die Zähler', async () => {
    const like = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      headers: { cookie: viewerCookie },
      payload: { type: 'like' },
    });
    expect(like.json()).toMatchObject({ likes: 1, dislikes: 0, myReaction: 'like' });

    const dislike = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      headers: { cookie: viewerCookie },
      payload: { type: 'dislike' },
    });
    expect(dislike.json()).toMatchObject({ likes: 0, dislikes: 1, myReaction: 'dislike' });

    // gleiche Reaktion erneut = entfernen
    const off = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      headers: { cookie: viewerCookie },
      payload: { type: 'dislike' },
    });
    expect(off.json()).toMatchObject({ likes: 0, dislikes: 0, myReaction: null });
  });

  it('anonym: Reaktion posten → 401, lesen → null', async () => {
    const post = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/reaction`,
      payload: { type: 'like' },
    });
    expect(post.statusCode).toBe(401);
    const get = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/reaction` });
    expect(get.json().myReaction).toBeNull();
  });
});

describe('Kommentare', () => {
  let commentId: string;

  it('erstellt Kommentare und Antworten (eine Ebene)', async () => {
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: viewerCookie },
      payload: { text: 'Starkes Video!' },
    });
    expect(comment.statusCode).toBe(201);
    commentId = comment.json().id;

    const reply = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: ownerCookie },
      payload: { text: 'Danke!', parentId: commentId },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().parentId).toBe(commentId);

    // Antwort auf eine Antwort hängt am Top-Level-Kommentar
    const nested = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: viewerCookie },
      payload: { text: 'Gerne!', parentId: reply.json().id },
    });
    expect(nested.json().parentId).toBe(commentId);

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/comments`,
    });
    expect(list.json().total).toBe(3);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0].replies).toHaveLength(2);
  });

  it('nur der Autor darf bearbeiten', async () => {
    const foreign = await app.inject({
      method: 'PATCH',
      url: `/api/v1/comments/${commentId}`,
      headers: { cookie: ownerCookie },
      payload: { text: 'gekapert' },
    });
    expect(foreign.statusCode).toBe(403);

    const own = await app.inject({
      method: 'PATCH',
      url: `/api/v1/comments/${commentId}`,
      headers: { cookie: viewerCookie },
      payload: { text: 'Starkes Video! (editiert)' },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().editedAt).not.toBeNull();
  });

  it('Kanal-Inhaber darf fremde Kommentare löschen (inkl. Antworten + Zähler)', async () => {
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/comments/${commentId}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/comments`,
    });
    expect(list.json().total).toBe(0);
    expect(list.json().items).toHaveLength(0);
  });

  it('private Videos: Kommentare für Fremde nicht erreichbar', async () => {
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: ownerCookie },
      payload: { visibility: 'private' },
    });
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: viewerCookie },
    });
    expect(list.statusCode).toBe(404);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: ownerCookie },
      payload: { visibility: 'public' },
    });
  });
});

describe('Kommentar-Reaktionen', () => {
  it('Standard schaltet um, toggle:false setzt nur (Liken-Knopf der Push-Nachricht)', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: viewerCookie },
      payload: { text: 'Bitte liken' },
    });
    const commentId = created.json().id as string;
    const react = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/comments/${commentId}/reaction`,
        headers: { cookie: ownerCookie },
        payload,
      });

    expect((await react({ type: 'like' })).json()).toMatchObject({
      likes: 1,
      myReaction: 'like',
    });
    // Zweimal setzen: bleibt gelikt (vorher nahm der zweite Klick das Like zurück)
    for (let i = 0; i < 2; i++) {
      expect((await react({ type: 'like', toggle: false })).json()).toMatchObject({
        likes: 1,
        dislikes: 0,
        myReaction: 'like',
      });
    }
    // Ohne Angabe weiterhin Umschalten
    expect((await react({ type: 'like' })).json()).toMatchObject({
      likes: 0,
      myReaction: null,
    });
    // Setzen wechselt auch die Art
    await react({ type: 'dislike', toggle: false });
    expect((await react({ type: 'like', toggle: false })).json()).toMatchObject({
      likes: 1,
      dislikes: 0,
      myReaction: 'like',
    });
    expect((await react({ type: 'like', toggle: 'nein' })).statusCode).toBe(400);
  });
});
