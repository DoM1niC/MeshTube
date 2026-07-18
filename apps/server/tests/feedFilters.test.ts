import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string; // erster Nutzer (Admin), Kanal A
let creator2Cookie: string; // zweiter Creator, Kanal B (nicht abonniert)
let viewerCookie: string; // Zuschauer, abonniert Kanal A, liked Kanal B
let channelA: string;
let channelB: string;
let videoA: string; // Kanal A, abonniert
let videoB: string; // Kanal B, geliked
let shortS: string; // Short auf Kanal A (kein Signal)
let shortB: string; // Short auf Kanal B (geliked → Signal)

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannel(cookie: string): Promise<string> {
  const res = await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie } });
  return res.json()[0].id as string;
}

// Fertiges, veröffentlichtes Video (direkt in der DB — kein Runner im Test)
async function makeVideo(
  cookie: string,
  channelId: string,
  title: string,
  opts: { duration?: number; isShort?: boolean; publishedAt?: number } = {},
): Promise<string> {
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
      publishedAt: opts.publishedAt ?? Date.now(),
      durationSeconds: opts.duration ?? 120,
      isShort: opts.isShort ?? false,
    })
    .where(eq(videos.id, id));
  return id;
}

async function feedIds(
  cookie: string | null,
  feed: string,
  type = 'video',
): Promise<string[]> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/videos/feed?type=${type}&feed=${feed}`,
    headers: cookie ? { cookie } : {},
  });
  return (res.json().items as { id: string }[]).map((v) => v.id);
}

beforeAll(async () => {
  app = await createTestApp();
  ownerCookie = await register('owner@feed.de', 'Owner');
  creator2Cookie = await register('creator2@feed.de', 'Creator2');
  viewerCookie = await register('viewer@feed.de', 'Viewer');
  channelA = await myChannel(ownerCookie);
  channelB = await myChannel(creator2Cookie);

  const t0 = Date.now();
  videoA = await makeVideo(ownerCookie, channelA, 'Video A', { duration: 100, publishedAt: t0 - 2000 });
  videoB = await makeVideo(creator2Cookie, channelB, 'Video B', { duration: 200, publishedAt: t0 - 1000 });
  shortS = await makeVideo(ownerCookie, channelA, 'Short S', { duration: 30, isShort: true, publishedAt: t0 - 500 });
  shortB = await makeVideo(creator2Cookie, channelB, 'Short B', { duration: 30, isShort: true, publishedAt: t0 - 400 });

  // Viewer abonniert Kanal A, liked Video B und Short B (aus Kanal B → Signal)
  await app.inject({
    method: 'POST',
    url: `/api/v1/subscriptions/channel/${channelA}`,
    headers: { cookie: viewerCookie },
  });
  for (const vid of [videoB, shortB]) {
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${vid}/reaction`,
      headers: { cookie: viewerCookie },
      payload: { type: 'like' },
    });
  }
});

afterAll(async () => {
  await app.close();
});

describe('Abo- & Für-dich-Feed', () => {
  it('„abos" enthält nur Videos abonnierter Kanäle (kein Short)', async () => {
    const ids = await feedIds(viewerCookie, 'abos');
    expect(ids).toContain(videoA);
    expect(ids).not.toContain(videoB); // Kanal B nicht abonniert
    expect(ids).not.toContain(shortS); // Shorts nicht im Video-Feed (getrennt)
  });

  it('„abos" mit type=short liefert die Shorts abonnierter Kanäle', async () => {
    const ids = await feedIds(viewerCookie, 'abos', 'short');
    expect(ids).toContain(shortS); // Short auf abonniertem Kanal A
    expect(ids).not.toContain(videoA); // Videos nicht im Short-Feed
    expect(ids).not.toContain(shortB); // Kanal B nicht abonniert
  });

  it('„fuer-dich" mischt abonnierte + gelikte Kanäle', async () => {
    const ids = await feedIds(viewerCookie, 'fuer-dich');
    expect(ids).toContain(videoA); // abonniert
    expect(ids).toContain(videoB); // Kanal von geliktem Video
    expect(ids).not.toContain(shortS);
  });

  it('„fuer-dich" fällt ohne Signale auf den öffentlichen Feed zurück', async () => {
    const fresh = await register('nosignals@feed.de', 'NoSignals');
    const ids = await feedIds(fresh, 'fuer-dich');
    // Ohne Abos/Likes → öffentliche Videos (videoA/videoB sind public)
    expect(ids).toContain(videoA);
    expect(ids).toContain(videoB);
  });

  it('Gäste bekommen bei „fuer-dich" den öffentlichen Feed', async () => {
    const ids = await feedIds(null, 'fuer-dich');
    expect(ids).toContain(videoA);
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe('Wiedergabe-Fortschritt & Weiterschauen', () => {
  it('speichert Fortschritt und liefert ihn sitzungsübergreifend zurück', async () => {
    const save = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/progress`,
      headers: { cookie: viewerCookie },
      payload: { position: 40, duration: 100 },
    });
    expect(save.statusCode).toBe(200);

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoA}/progress`,
      headers: { cookie: viewerCookie },
    });
    expect(get.json().position).toBe(40);
    expect(get.json().completed).toBe(false);
  });

  it('zeigt angefangene Videos im „weiterschauen"-Feed mit watchedSeconds', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=video&feed=weiterschauen',
      headers: { cookie: viewerCookie },
    });
    const item = (res.json().items as { id: string; watchedSeconds: number }[]).find(
      (v) => v.id === videoA,
    );
    expect(item).toBeDefined();
    expect(item!.watchedSeconds).toBe(40);
  });

  it('entfernt fertig geschaute Videos aus „weiterschauen" und „fuer-dich"', async () => {
    // fast bis zum Ende → completed
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/progress`,
      headers: { cookie: viewerCookie },
      payload: { position: 99, duration: 100 },
    });
    const cont = await feedIds(viewerCookie, 'weiterschauen');
    expect(cont).not.toContain(videoA);

    const fuerDich = await feedIds(viewerCookie, 'fuer-dich');
    expect(fuerDich).not.toContain(videoA); // fertig Geschautes ausgeblendet
  });

  it('latcht „fertig": erneutes Öffnen (Position 0) setzt completed nicht zurück', async () => {
    // videoA wurde im vorigen Test fertig geschaut → erneutes Öffnen startet bei 0
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoA}/progress`,
      headers: { cookie: viewerCookie },
      payload: { position: 3, duration: 100 },
    });
    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoA}/progress`,
      headers: { cookie: viewerCookie },
    });
    expect(get.json().completed).toBe(true); // bleibt fertig
    const cont = await feedIds(viewerCookie, 'weiterschauen');
    expect(cont).not.toContain(videoA); // taucht NICHT wieder auf
  });

  it('trackt Shorts NICHT (kein Fortschritt, nicht in weiterschauen)', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${shortS}/progress`,
      headers: { cookie: viewerCookie },
      payload: { position: 15, duration: 30 },
    });
    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${shortS}/progress`,
      headers: { cookie: viewerCookie },
    });
    expect(get.json().position).toBe(0); // nicht gespeichert
    const cont = await feedIds(viewerCookie, 'weiterschauen');
    expect(cont).not.toContain(shortS);
  });

  it('Fortschritt erfordert Authentifizierung', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoB}/progress`,
      payload: { position: 10, duration: 200 },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('Personalisierter Shorts-Feed („Für dich" für Stories)', () => {
  async function shortIds(cookie: string | null): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short',
      headers: cookie ? { cookie } : {},
    });
    return (res.json().items as { id: string }[]).map((v) => v.id);
  }

  it('rankt Shorts aus geliktem Kanal (Signal) nach vorne', async () => {
    const ids = await shortIds(viewerCookie);
    expect(ids).toContain(shortB);
    // shortB (Kanal B geliked → Score) steht vor shortS (Kanal A, kein Signal)
    expect(ids.indexOf(shortB)).toBeLessThan(ids.indexOf(shortS));
  });

  it('rankt bereits geschaute Shorts nach hinten (füllt auf, statt leer zu wirken)', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${shortS}/view`,
      headers: { cookie: viewerCookie },
    });
    const ids = await shortIds(viewerCookie);
    expect(ids).toContain(shortB); // ungeschaut bleibt vorne
    // Kleine Instanz: reicht das Ungeschaute nicht, wird mit bereits Gesehenem
    // aufgefüllt (kein leerer Feed) — dann steht shortS aber HINTER dem ungeschauten shortB.
    if (ids.includes(shortS)) {
      expect(ids.indexOf(shortB)).toBeLessThan(ids.indexOf(shortS));
    }
  });

  it('Gäste bekommen den chronologischen Shorts-Feed (inkl. „geschauter")', async () => {
    const ids = await shortIds(null);
    expect(ids).toContain(shortS);
    expect(ids).toContain(shortB);
  });
});

describe('Verwandte Videos — Filter (Watch-Seite)', () => {
  async function relatedIds(videoId: string, filter: string): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/related?filter=${filter}`,
    });
    expect(res.statusCode).toBe(200);
    return (res.json().items as { id: string }[]).map((v) => v.id);
  }

  it('„kanal" liefert nur Inhalte desselben Kanals (nicht das Video selbst)', async () => {
    const ids = await relatedIds(videoA, 'kanal'); // videoA liegt auf Kanal A
    expect(ids).not.toContain(videoA); // nicht das aktuelle Video
    expect(ids).not.toContain(videoB); // videoB liegt auf Kanal B
    expect(ids).toContain(shortS); // shortS liegt auf Kanal A
  });

  it('„neu" liefert aktuelle Videos anderer Kanäle', async () => {
    const ids = await relatedIds(videoA, 'neu');
    expect(ids).not.toContain(videoA);
    expect(ids).toContain(videoB);
  });

  it('„aehnlich" und „empfehlungen" antworten gültig', async () => {
    expect(await relatedIds(videoA, 'aehnlich')).not.toContain(videoA);
    expect(await relatedIds(videoA, 'empfehlungen')).not.toContain(videoA);
  });

  it('GET /videos/home-remote ist registriert (leer, wenn Setting aus)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/videos/home-remote' });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().items)).toBe(true);
  });
});
