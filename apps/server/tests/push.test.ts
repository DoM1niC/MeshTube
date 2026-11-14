import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
// Mock-UnifiedPush-Gateway: nimmt POSTs entgegen wie ein echter Endpoint
let receiver: FastifyInstance;
let receiverUrl: string;
type ReceivedPush = {
  kind?: string;
  title?: string;
  body?: string;
  url?: string;
  image?: string;
  notificationId?: string;
  commentId?: string;
  readLabel?: string;
  likeLabel?: string;
  // Dismiss-Signal (Aufräumen nach Gelesen/Löschen)
  type?: string;
  all?: boolean;
};
const received: ReceivedPush[] = [];
// zweites Gerät: das des Abonnenten (neue Videos des Kanals)
const receivedByFollower: ReceivedPush[] = [];

let ownerToken: string;
let otherCookie: string;
let channelId: string;

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timeout beim Warten auf Push');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function createReadyVideo(title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  expect(draft.statusCode).toBe(201);
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(videos).set({ status: 'ready', visibility: 'public' }).where(eq(videos.id, id));
  return id;
}

beforeAll(async () => {
  app = await createTestApp();

  receiver = Fastify();
  receiver.post('/push', async (req) => {
    received.push(req.body as ReceivedPush);
    return { ok: true };
  });
  receiver.post('/push-follower', async (req) => {
    receivedByFollower.push(req.body as ReceivedPush);
    return { ok: true };
  });
  await receiver.listen({ port: 0, host: '127.0.0.1' });
  const address = receiver.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  receiverUrl = `http://127.0.0.1:${port}/push`;

  // Registrierung mit returnToken → { user, sessionToken } für Bearer-Auth
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'push-owner@test.de',
      password: 'passwort123',
      displayName: 'PushOwner',
      returnToken: true,
    },
  });
  expect(owner.statusCode).toBe(201);
  expect(owner.json().user.email).toBe('push-owner@test.de');
  ownerToken = owner.json().sessionToken as string;
  expect(ownerToken).toBeTruthy();

  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'push-other@test.de', password: 'passwort123', displayName: 'PushOther' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);

  // Kanal des Owners über Bearer-Auth holen (verifiziert den Header-Weg)
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  expect(mine.statusCode).toBe(200);
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
  await receiver.close();
});

describe('Bearer-Auth', () => {
  it('akzeptiert Authorization: Bearer überall, wo Cookie-Auth gilt', async () => {
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe('push-owner@test.de');
  });

  it('liefert beim Login mit returnToken einen frischen Token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'push-owner@test.de', password: 'passwort123', returnToken: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe('push-owner@test.de');
    expect(res.json().sessionToken).toBeTruthy();
  });
});

describe('Push-Subscriptions & Zustellung', () => {
  it('registriert einen UnifiedPush-Endpoint (Upsert bei Duplikat)', async () => {
    for (let i = 0; i < 2; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/push/subscriptions',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { kind: 'unifiedpush', endpoint: receiverUrl },
      });
      expect(res.statusCode).toBe(201);
    }
  });

  it('lehnt unbekannte kinds ab', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/push/subscriptions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { kind: 'apns', endpoint: receiverUrl },
    });
    expect(res.statusCode).toBe(400);
  });

  it('ein fremder Nutzer kann das Push-Abo eines anderen NICHT löschen', async () => {
    // other kennt den Endpoint und versucht ihn zu löschen …
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/v1/push/subscriptions',
      headers: { cookie: otherCookie },
      payload: { endpoint: receiverUrl },
    });
    expect(del.statusCode).toBe(200);
    // … das Abo des Eigentümers besteht weiter
    const status = await app.inject({
      method: 'GET',
      url: `/api/v1/push/subscriptions/status?endpoint=${encodeURIComponent(receiverUrl)}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(status.json().active).toBe(true);
  });

  it('stellt Kommentar-Benachrichtigungen als Push zu', async () => {
    const videoId = await createReadyVideo('Push-Video');
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: otherCookie },
      payload: { text: 'Starkes Video!' },
    });
    expect(res.statusCode).toBe(201);
    const commentId = (res.json() as { id: string }).id;

    await waitFor(() => received.length > 0);
    const push = received[0]!;
    expect(push.kind).toBe('comment');
    expect(push.title).toContain('kommentiert');
    expect(push.body).toBe('Starkes Video!');
    // Kommentar-Benachrichtigung verlinkt + hebt den Kommentar hervor (?comment=…#kommentare)
    expect(push.url).toBe(`/watch/${videoId}?comment=${commentId}#kommentare`);
    expect(push.commentId).toBe(commentId);
    // Knopf-Beschriftungen in der Sprache des Empfängers (der Service Worker kennt sie nicht)
    expect(push.likeLabel).toBe('Liken');
    expect(push.readLabel).toBe('Gelesen');
    // Video ohne Standbild → kein Bild
    expect(push.image).toBeUndefined();
  });

  it('Push in der gemerkten Sprache des Empfängers — Nutzerinhalte bleiben unübersetzt', async () => {
    const setLocale = (locale: 'de' | 'en') =>
      app.inject({
        method: 'PATCH',
        url: '/api/v1/users/me/locale',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { locale },
      });
    expect((await setLocale('en')).statusCode).toBe(200);
    const videoId = await createReadyVideo('Push-Video-EN');
    const before = received.length;
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: otherCookie },
      payload: { text: 'Great video!' },
    });
    await waitFor(() => received.length > before);
    const push = received[received.length - 1]!;
    expect(push.title).toBe('PushOther commented on your video');
    expect(push.body).toBe('Great video!');
    expect(push.likeLabel).toBe('Like');
    expect(push.readLabel).toBe('Mark as read');
    await setLocale('de');
  });

  it('DELETE entfernt den Endpoint — keine weiteren Pushes', async () => {
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/v1/push/subscriptions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { endpoint: receiverUrl },
    });
    expect(del.statusCode).toBe(200);

    const count = received.length;
    const videoId = await createReadyVideo('Push-Video-2');
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: otherCookie },
      payload: { text: 'Noch ein Kommentar' },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received.length).toBe(count);
  });

  // ── Dismiss-Sync: Gelesen/Gelöscht in der Glocke räumt Geräte-Notifications ab ──

  it('einzeln gelesen → dismiss-Push mit derselben notificationId', async () => {
    // Endpoint neu registrieren (der DELETE-Test davor hat ihn entfernt)
    const sub = await app.inject({
      method: 'POST',
      url: '/api/v1/push/subscriptions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { kind: 'unifiedpush', endpoint: receiverUrl },
    });
    expect(sub.statusCode).toBe(201);

    const videoId = await createReadyVideo('Dismiss-Video');
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/comments`,
      headers: { cookie: otherCookie },
      payload: { text: 'Bitte aufräumen!' },
    });
    await waitFor(() => received.some((p) => p.notificationId && p.body === 'Bitte aufräumen!'));
    const notifId = received.find((p) => p.body === 'Bitte aufräumen!')!.notificationId!;

    const count = received.length;
    const read = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${notifId}/read`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(read.statusCode).toBe(200);
    await waitFor(() => received.length > count);
    const dismiss = received[received.length - 1]!;
    expect(dismiss.type).toBe('dismiss');
    expect(dismiss.notificationId).toBe(notifId);
    expect(dismiss.all).toBeUndefined();
  });

  it('read-all → dismiss-Push mit all=true', async () => {
    const count = received.length;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.statusCode).toBe(200);
    await waitFor(() => received.length > count);
    const dismiss = received[received.length - 1]!;
    expect(dismiss.type).toBe('dismiss');
    expect(dismiss.all).toBe(true);
  });

  it('alle löschen → dismiss-Push mit all=true', async () => {
    const count = received.length;
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.statusCode).toBe(200);
    await waitFor(() => received.length > count);
    expect(received[received.length - 1]!.type).toBe('dismiss');
    expect(received[received.length - 1]!.all).toBe(true);

    // aufräumen: Endpoint wieder entfernen, damit der Logout-Test unbeeinflusst bleibt
    await app.inject({
      method: 'DELETE',
      url: '/api/v1/push/subscriptions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { endpoint: receiverUrl },
    });
  });

  // ── Art + Vorschaubild (eigener Benachrichtigungskanal je Art in der App) ──

  it('neue Videos/Shorts: kind je Art, Bild nur bei öffentlichen, nicht sensiblen', async () => {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const { notifyFollowersOfVideo } = await import('../src/services/notifications.js');
    const withThumb = async (title: string, patch: Partial<typeof videos.$inferInsert> = {}) => {
      const id = await createReadyVideo(title);
      await db
        .update(videos)
        .set({
          thumbnailPath: `videos/${id}/thumb-1.webp`,
          publishedAt: Date.now() - 1000,
          ...patch,
        })
        .where(eq(videos.id, id));
      return id;
    };

    const follow = await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: otherCookie },
    });
    expect(follow.statusCode).toBeLessThan(300);
    const followerEndpoint = receiverUrl.replace(/\/push$/, '/push-follower');
    const sub = await app.inject({
      method: 'POST',
      url: '/api/v1/push/subscriptions',
      headers: { cookie: otherCookie },
      payload: { kind: 'unifiedpush', endpoint: followerEndpoint },
    });
    expect(sub.statusCode).toBe(201);

    const videoId = await withThumb('Mit Bild');
    await notifyFollowersOfVideo(videoId);
    await waitFor(() => receivedByFollower.length > 0);
    const push = receivedByFollower[receivedByFollower.length - 1]!;
    expect(push.kind).toBe('new-video');
    expect(push.url).toBe(`/watch/${videoId}`);
    // ABSOLUT: das Gerät lädt das Bild selbst, ohne Bezug zur Instanz-Origin
    expect(push.image).toBe(`http://localhost:5173/media/videos/${videoId}/thumb-1.webp`);
    expect(push.image).not.toContain('?');

    const shortId = await withThumb('Heikler Short', { isShort: true, sensitiveType: 'violent' });
    const before = receivedByFollower.length;
    await notifyFollowersOfVideo(shortId);
    await waitFor(() => receivedByFollower.length > before);
    const short = receivedByFollower[receivedByFollower.length - 1]!;
    expect(short.kind).toBe('new-short');
    expect(short.url).toBe(`/shorts/${shortId}`);
    expect(short.image).toBeUndefined();

    // Kommentar-Push an den Inhaber: Bild nur, wenn auch ein Gast das Video sähe
    await app.inject({
      method: 'POST',
      url: '/api/v1/push/subscriptions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { kind: 'unifiedpush', endpoint: receiverUrl },
    });
    const commentOn = async (id: string) => {
      const count = received.length;
      await app.inject({
        method: 'POST',
        url: `/api/v1/videos/${id}/comments`,
        headers: { cookie: otherCookie },
        payload: { text: `Kommentar zu ${id}` },
      });
      await waitFor(() => received.length > count);
      return received[received.length - 1]!;
    };
    expect((await commentOn(videoId)).image).toBe(push.image);
    const unlisted = await withThumb('Nur per Link', { visibility: 'unlisted' });
    const hidden = await commentOn(unlisted);
    expect(hidden.kind).toBe('comment');
    expect(hidden.image).toBeUndefined();

    for (const endpoint of [receiverUrl, followerEndpoint]) {
      await app.inject({
        method: 'DELETE',
        url: '/api/v1/push/subscriptions',
        headers:
          endpoint === receiverUrl
            ? { authorization: `Bearer ${ownerToken}` }
            : { cookie: otherCookie },
        payload: { endpoint },
      });
    }
  });

  it('zu lange Nachrichten werden gekürzt, nicht zu kaputtem JSON abgeschnitten', async () => {
    const { fitPushMessage, PUSH_MAX_BYTES } = await import('../src/services/push.js');
    const message = {
      kind: 'comment' as const,
      title: 'Titel',
      body: '😀"'.repeat(3000),
      url: '/watch/x',
      image: 'https://example.org/bild.webp',
    };
    const fitted = fitPushMessage(message);
    const json = JSON.stringify(fitted);
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(PUSH_MAX_BYTES);
    const parsed = JSON.parse(json) as typeof message;
    expect(parsed.body.endsWith('…')).toBe(true);
    // ein Emoji wird nie halbiert (kein einzelnes Surrogat)
    expect(parsed.body).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(parsed.title).toBe('Titel');
    expect(parsed.image).toBe(message.image);
    // Passt sie, bleibt sie unverändert
    expect(fitPushMessage({ ...message, body: 'kurz' })).toEqual({ ...message, body: 'kurz' });
  });

  it('Logout invalidiert Bearer-Sessions', async () => {
    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(logout.statusCode).toBe(200);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(me.statusCode).toBe(401);
  });
});
