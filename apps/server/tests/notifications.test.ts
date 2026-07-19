import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let sub1Cookie: string;
let sub2Cookie: string;
let channelId: string;
let videoA: string;

// Kommentartext > 120 Zeichen → Excerpt muss gekürzt werden
const longText = `Mega! ${'a'.repeat(140)}`;

async function createReadyVideo(title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  // Status "ready" direkt in der DB setzen (wie in videos.test.ts) und danach
  // notifyFollowersOfVideo direkt aufrufen — simuliert den Publish-Pfad.
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', visibility: 'public', publishedAt: Date.now() })
    .where(eq(videos.id, id));
  return id;
}

async function notify(videoId: string): Promise<void> {
  const { notifyFollowersOfVideo } = await import('../src/services/notifications.js');
  await notifyFollowersOfVideo(videoId);
}

async function listFor(cookie: string) {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/notifications',
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: Array<{
      id: string;
      type: string;
      createdAt: number;
      readAt: number | null;
      video: { id: string; title: string; thumbnailUrl: string | null } | null;
      actor: { name: string; avatarUrl: string | null } | null;
      excerpt: string | null;
    }>;
    nextCursor: number | null;
    unread: number;
  };
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const sub1 = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'sub1@test.de', password: 'passwort123', displayName: 'Sub Eins' },
  });
  sub1Cookie = extractSessionCookie(sub1.headers['set-cookie']);
  const sub2 = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'sub2@test.de', password: 'passwort123', displayName: 'Sub Zwei' },
  });
  sub2Cookie = extractSessionCookie(sub2.headers['set-cookie']);

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
});

describe('Neue-Video-Benachrichtigungen', () => {
  it('benachrichtigt Abonnenten (Default personalized), nicht den Inhaber — idempotent', async () => {
    const subscribe = await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: sub1Cookie },
    });
    expect(subscribe.statusCode).toBe(200);

    videoA = await createReadyVideo('Erstes Video');
    await notify(videoA);

    const forSub1 = await listFor(sub1Cookie);
    expect(forSub1.items).toHaveLength(1);
    expect(forSub1.items[0]).toMatchObject({ type: 'new-video', readAt: null, excerpt: null });
    expect(forSub1.items[0]!.video?.title).toBe('Erstes Video');
    expect(forSub1.items[0]!.actor?.name).toBe('Owner');
    expect(forSub1.unread).toBe(1);

    // Kanal-Inhaber bekommt keine Benachrichtigung über das eigene Video
    const forOwner = await listFor(ownerCookie);
    expect(forOwner.items).toHaveLength(0);

    // zweiter Aufruf erzeugt keine Duplikate (followersNotifiedAt gesetzt)
    await notify(videoA);
    expect((await listFor(sub1Cookie)).items).toHaveLength(1);
  });

  it('notifyLevel "none" unterdrückt Benachrichtigungen', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: sub2Cookie },
    });
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: sub2Cookie },
      payload: { notifyLevel: 'none' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toEqual({ subscribed: true, notifyLevel: 'none' });

    const videoB = await createReadyVideo('Zweites Video');
    await notify(videoB);

    expect((await listFor(sub2Cookie)).items).toHaveLength(0);
    expect((await listFor(sub1Cookie)).items).toHaveLength(2);
  });
});

describe('Kommentar-Benachrichtigungen', () => {
  let sub1CommentId: string;
  let ownerCommentId: string;

  it('Top-Level-Kommentar → video-comment an den Kanal-Inhaber (mit Excerpt)', async () => {
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: sub1Cookie },
      payload: { text: longText },
    });
    expect(comment.statusCode).toBe(201);
    sub1CommentId = comment.json().id;

    const forOwner = await listFor(ownerCookie);
    expect(forOwner.items).toHaveLength(1);
    expect(forOwner.items[0]!.type).toBe('video-comment');
    expect(forOwner.items[0]!.actor?.name).toBe('Sub Eins');
    expect(forOwner.items[0]!.video?.title).toBe('Erstes Video');
    // gekürzt auf 120 Zeichen inkl. Ellipse
    expect(forOwner.items[0]!.excerpt).toHaveLength(120);
    expect(forOwner.items[0]!.excerpt!.endsWith('…')).toBe(true);

    // eigener Kommentar auf dem eigenen Video erzeugt nichts
    const own = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: ownerCookie },
      payload: { text: 'Eigenwerbung in eigener Sache' },
    });
    ownerCommentId = own.json().id;
    expect((await listFor(ownerCookie)).items).toHaveLength(1);
  });

  it('Antwort auf fremden Kommentar → comment-reply an den Parent-Autor', async () => {
    const reply = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: ownerCookie },
      payload: { text: 'Danke dir!', parentId: sub1CommentId },
    });
    expect(reply.statusCode).toBe(201);

    const forSub1 = await listFor(sub1Cookie);
    expect(forSub1.items).toHaveLength(3);
    expect(forSub1.items[0]).toMatchObject({ type: 'comment-reply', excerpt: 'Danke dir!' });
    expect(forSub1.items[0]!.actor?.name).toBe('Owner');

    // Antwort an den Kanal-Inhaber → genau EINE Benachrichtigung (comment-reply)
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: sub1Cookie },
      payload: { text: 'Sehe ich auch so', parentId: ownerCommentId },
    });
    const forOwner = await listFor(ownerCookie);
    expect(forOwner.items).toHaveLength(2);
    expect(forOwner.items.filter((n) => n.type === 'comment-reply')).toHaveLength(1);
    expect(forOwner.items.filter((n) => n.type === 'video-comment')).toHaveLength(1);
  });
});

describe('Ungelesen-Zähler & read-all', () => {
  it('zählt korrekt, read-all setzt auf 0, Liste bleibt angereichert', async () => {
    const count = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/unread-count',
      headers: { cookie: sub1Cookie },
    });
    expect(count.json()).toEqual({ unread: 3 });

    const readAll = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: { cookie: sub1Cookie },
    });
    expect(readAll.json()).toEqual({ ok: true });

    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/unread-count',
      headers: { cookie: sub1Cookie },
    });
    expect(after.json()).toEqual({ unread: 0 });

    const list = await listFor(sub1Cookie);
    expect(list.unread).toBe(0);
    expect(list.items.every((n) => n.readAt !== null)).toBe(true);
    expect(list.items[0]!.video?.title).toBeTruthy();
    expect(list.items[0]!.actor?.name).toBeTruthy();
  });
});

describe('Abo-Benachrichtigungsstufe', () => {
  it('PATCH ohne Abo → 404, Status liefert notifyLevel', async () => {
    // Owner hat den eigenen Kanal nicht abonniert
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { notifyLevel: 'all' },
    });
    expect(patch.statusCode).toBe(404);
    expect(patch.json().error.code).toBe('NOT_SUBSCRIBED');

    const status1 = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/status/${channelId}`,
      headers: { cookie: sub1Cookie },
    });
    expect(status1.json()).toMatchObject({ subscribed: true, notifyLevel: 'personalized' });

    const status2 = await app.inject({
      method: 'GET',
      url: `/api/v1/subscriptions/status/${channelId}`,
      headers: { cookie: sub2Cookie },
    });
    expect(status2.json()).toMatchObject({ subscribed: true, notifyLevel: 'none' });

    // ungültige Stufe → Zod-Validierungsfehler
    const invalid = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: sub1Cookie },
      payload: { notifyLevel: 'laut' },
    });
    expect(invalid.statusCode).toBe(400);
  });
});


describe('Erwähnungen (@handle)', () => {
  let sub2Handle = '';

  beforeAll(async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: sub2Cookie },
    });
    sub2Handle = mine.json()[0].handle as string;
  });

  it('Suggest liefert lokale Kanäle (Auth nötig, leeres q = leer)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/mentions/suggest?q=sub',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<{ kind: string; name: string; handle: string }>;
    expect(items.some((i) => i.handle === sub2Handle)).toBe(true);
    expect(items.every((i) => i.kind === 'channel' || i.kind === 'remote')).toBe(true);

    const empty = await app.inject({
      method: 'GET',
      url: '/api/v1/mentions/suggest?q=',
      headers: { cookie: ownerCookie },
    });
    expect(empty.json().items).toEqual([]);

    const anon = await app.inject({ method: 'GET', url: '/api/v1/mentions/suggest?q=sub' });
    expect(anon.statusCode).toBe(401);
  });

  it('@handle im Kommentar → comment-mention an den Kanal-Inhaber', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: sub1Cookie },
      payload: { text: `Hey @${sub2Handle}, schau dir das an!` },
    });
    expect(res.statusCode).toBe(201);

    const list = await listFor(sub2Cookie);
    const mention = list.items.find((n) => n.type === 'comment-mention');
    expect(mention).toBeDefined();
    expect(mention!.actor?.name).toBe('Sub Eins');
    expect(mention!.excerpt).toContain('schau dir das an');
  });

  it('Video-Inhaber bekommt für denselben Kommentar KEINE zusätzliche Mention', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const ownerHandle = mine.json()[0].handle as string;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: sub1Cookie },
      payload: { text: `@${ownerHandle} tolles Video!` },
    });
    expect(res.statusCode).toBe(201);

    const list = await listFor(ownerCookie);
    const forComment = list.items.filter((n) => n.excerpt?.includes('tolles Video'));
    expect(forComment).toHaveLength(1);
    expect(forComment[0]!.type).toBe('video-comment');
  });

  it('Selbst-Erwähnung und @handle@domain lösen keine Mention aus', async () => {
    const mineSub1 = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: sub1Cookie },
    });
    const sub1Handle = mineSub1.json()[0].handle as string;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/comments`,
      headers: { cookie: sub1Cookie },
      payload: { text: `Notiz an @${sub1Handle} und @${sub2Handle}@fremde-instanz.tld` },
    });
    expect(res.statusCode).toBe(201);

    const sub1List = await listFor(sub1Cookie);
    expect(
      sub1List.items.some(
        (n) => n.type === 'comment-mention' && n.excerpt?.includes('Notiz an'),
      ),
    ).toBe(false);
    const sub2List = await listFor(sub2Cookie);
    expect(
      sub2List.items.some(
        (n) => n.type === 'comment-mention' && n.excerpt?.includes('Notiz an'),
      ),
    ).toBe(false);
  });
});

describe('Benachrichtigungs-Einstellungen (Prefs)', () => {
  it('liefert Defaults (alles an) und speichert Änderungen', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/prefs',
      headers: { cookie: sub1Cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()['new-video']).toBe(true);
    expect(res.json().comments).toBe(true);

    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/notifications/prefs',
      headers: { cookie: sub1Cookie },
      payload: { 'new-video': false },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json()['new-video']).toBe(false);
    expect(patch.json().live).toBe(true);
  });

  it('deaktivierter Typ unterdrückt die Benachrichtigung', async () => {
    // sub2 steht aus dem Abo-Stufen-Test auf 'none' → zurück auf 'all'
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: sub2Cookie },
      payload: { notifyLevel: 'all' },
    });
    // sub1 hat 'new-video' deaktiviert (Test oben), sub2 nicht
    const videoId = await createReadyVideo('prefs-filter');
    await notify(videoId);

    const sub1List = await listFor(sub1Cookie);
    expect(
      sub1List.items.some((n) => n.type === 'new-video' && n.video?.id === videoId),
    ).toBe(false);
    const sub2List = await listFor(sub2Cookie);
    expect(
      sub2List.items.some((n) => n.type === 'new-video' && n.video?.id === videoId),
    ).toBe(true);

    // wieder aktivieren → nächstes Video kommt an
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/notifications/prefs',
      headers: { cookie: sub1Cookie },
      payload: { 'new-video': true },
    });
    const videoId2 = await createReadyVideo('prefs-wieder-an');
    await notify(videoId2);
    const sub1After = await listFor(sub1Cookie);
    expect(
      sub1After.items.some((n) => n.type === 'new-video' && n.video?.id === videoId2),
    ).toBe(true);
  });
});
