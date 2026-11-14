import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let channelId: string;

async function createReadyVideo(
  title: string,
  opts: { isShort?: boolean; tags?: string[]; visibility?: string } = {},
): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${id}`,
    headers: { cookie },
    payload: { visibility: opts.visibility ?? 'public', tags: opts.tags ?? [] },
  });
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({ status: 'ready', isShort: opts.isShort ?? false, publishedAt: Date.now() })
    .where(eq(videos.id, id));
  const { reindexVideo } = await import('../src/services/search.js');
  await reindexVideo(id);
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'feed@test.de', password: 'passwort123', displayName: 'Feeder' },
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

describe('Feed', () => {
  it('liefert nur öffentliche, fertige Videos — Shorts getrennt filterbar', async () => {
    const publicId = await createReadyVideo('Katzenvideo Compilation');
    const shortId = await createReadyVideo('Kurzer Clip', { isShort: true });
    const privateId = await createReadyVideo('Geheimes Video', { visibility: 'private' });

    const feed = await app.inject({ method: 'GET', url: '/api/v1/videos/feed' });
    const ids = feed.json().items.map((v: { id: string }) => v.id);
    expect(ids).toContain(publicId);
    expect(ids).toContain(shortId);
    expect(ids).not.toContain(privateId);

    const shortsOnly = await app.inject({ method: 'GET', url: '/api/v1/videos/feed?type=short' });
    const shortIds = shortsOnly.json().items.map((v: { id: string }) => v.id);
    expect(shortIds).toContain(shortId);
    expect(shortIds).not.toContain(publicId);
  });
});

describe('Suche (FTS5)', () => {
  it('findet Videos über Titel-Präfixe und Tags', async () => {
    const id = await createReadyVideo('Anleitung Holzregal bauen', { tags: ['heimwerken'] });

    const byTitle = await app.inject({ method: 'GET', url: '/api/v1/search?q=holzreg' });
    expect(byTitle.json().items.map((v: { id: string }) => v.id)).toContain(id);

    const byTag = await app.inject({ method: 'GET', url: '/api/v1/search?q=heimwerken' });
    expect(byTag.json().items.map((v: { id: string }) => v.id)).toContain(id);
  });

  it('liefert private Videos nie über die Suche', async () => {
    const id = await createReadyVideo('Streng vertrauliche Doku', { visibility: 'private' });
    const res = await app.inject({ method: 'GET', url: '/api/v1/search?q=vertraulich' });
    expect(res.json().items.map((v: { id: string }) => v.id)).not.toContain(id);
  });

  it('gelöschte Videos verschwinden aus dem Index', async () => {
    const id = await createReadyVideo('Fluechtiges Einhorn Video');
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/videos/${id}`,
      headers: { cookie },
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/search?q=einhorn' });
    expect(res.json().items.map((v: { id: string }) => v.id)).not.toContain(id);
  });
});

describe('Tag-Seiten', () => {
  it('listet öffentliche Videos zu einem Tag', async () => {
    const id = await createReadyVideo('Gaming Highlights', { tags: ['gaming'] });
    const res = await app.inject({ method: 'GET', url: '/api/v1/tags/gaming/videos' });
    expect(res.json().items.map((v: { id: string }) => v.id)).toContain(id);
  });

  it('trennt Videos und Shorts über type (Tag-Seite + Wiedergabeliste)', async () => {
    const video = await createReadyVideo('Bergtour Doku', { tags: ['berge'] });
    const short = await createReadyVideo('Gipfel in 30 Sekunden', {
      tags: ['berge'],
      isShort: true,
    });
    const ids = async (query: string) =>
      (await app.inject({ method: 'GET', url: `/api/v1/tags/berge/videos${query}` }))
        .json()
        .items.map((v: { id: string }) => v.id);

    expect(await ids('')).toEqual(expect.arrayContaining([video, short]));
    expect(await ids('?type=video')).toEqual([video]);
    expect(await ids('?type=short')).toEqual([short]);
  });
});

describe('Tag-Seiten: Blättern', () => {
  it('überspringt an der Seitengrenze nichts, was auf dieselbe Millisekunde fällt', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await createReadyVideo(`Gleichzeitig ${i}`, { tags: ['zeitgleich'] }));
    const older = await createReadyVideo('Davor', { tags: ['zeitgleich'] });
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq, inArray } = await import('drizzle-orm');
    const at = Date.now() - 60_000;
    await db.update(videos).set({ publishedAt: at }).where(inArray(videos.id, ids));
    await db
      .update(videos)
      .set({ publishedAt: at - 1000 })
      .where(eq(videos.id, older));

    const seen: string[] = [];
    let cursor: number | null = null;
    for (let page = 0; page < 10; page++) {
      const url = `/api/v1/tags/zeitgleich/videos?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const body = (await app.inject({ method: 'GET', url })).json() as {
        items: { id: string }[];
        nextCursor: number | null;
      };
      seen.push(...body.items.map((v) => v.id));
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    expect(seen[5]).toBe(older);

    // Alter Cursor (bloßer Zeitstempel, Seite über ein Update hinweg offen) gilt weiter
    const legacy = (
      await app.inject({ method: 'GET', url: `/api/v1/tags/zeitgleich/videos?cursor=${at}` })
    ).json() as { items: { id: string }[] };
    expect(legacy.items.map((v) => v.id)).toEqual([older]);
  });
});

describe('Aufrufzähler', () => {
  it('zählt dedupliziert pro Zuschauer', async () => {
    const id = await createReadyVideo('View-Test Video');

    // gleicher Zuschauer zweimal → 1 View
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view`, headers: { cookie } });
    // anderer (anonymer) Zuschauer → +1
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${id}/view`,
      headers: { 'user-agent': 'anderer-browser' },
      remoteAddress: '10.1.2.3',
    });

    const video = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(video.json().views).toBe(2);
  });

  it('private Videos können von Fremden nicht gezählt werden', async () => {
    const id = await createReadyVideo('Privater View-Test', { visibility: 'private' });
    const res = await app.inject({ method: 'POST', url: `/api/v1/videos/${id}/view` });
    expect(res.statusCode).toBe(404);
  });
});

describe('Related', () => {
  it('liefert weitere Videos ohne das aktuelle', async () => {
    const a = await createReadyVideo('Related A');
    await createReadyVideo('Related B');
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${a}/related` });
    const ids = res.json().items.map((v: { id: string }) => v.id);
    expect(ids).not.toContain(a);
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe('Kanal-Suche', () => {
  let astroChannelId: string;

  it('findet Kanäle über Teilstring — unabhängig von Groß-/Kleinschreibung', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie },
      payload: { name: 'Astronomie Deluxe' },
    });
    expect(created.statusCode).toBe(201);
    astroChannelId = created.json().id;

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search',
      query: { q: 'TRONOMIE' },
    });
    expect(res.statusCode).toBe(200);
    const hits = res.json().channels;
    expect(hits.map((c: { id: string }) => c.id)).toContain(astroChannelId);
    expect(hits.find((c: { id: string }) => c.id === astroChannelId).handle).toBe(
      'astronomie-deluxe',
    );
  });

  it('type=channel liefert nur Kanäle (items bleibt leer)', async () => {
    await createReadyVideo('Astronomie Grundlagen');
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search',
      query: { q: 'astronomie', type: 'channel' },
    });
    const body = res.json();
    expect(body.items).toEqual([]);
    expect(body.channels.map((c: { id: string }) => c.id)).toContain(astroChannelId);
  });

  it('type=video liefert Videos, aber keine Kanäle', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search',
      query: { q: 'astronomie', type: 'video' },
    });
    const body = res.json();
    expect(body.channels).toEqual([]);
    expect(body.items.length).toBeGreaterThan(0);
  });
});

describe('Suchvorschläge (meistgesucht)', () => {
  it('trackt Suchen mit Treffern — häufigere Begriffe stehen vorn', async () => {
    await createReadyVideo('Suggestix Alpha Doku');
    await createReadyVideo('Suggestix Beta Doku');

    // "suggestix alpha" zweimal (zweite Schreibweise wird auf dieselbe Query normalisiert),
    // "suggestix beta" einmal — alle mit Treffern
    await app.inject({ method: 'GET', url: '/api/v1/search', query: { q: 'suggestix alpha' } });
    await app.inject({
      method: 'GET',
      url: '/api/v1/search',
      query: { q: '  Suggestix   Alpha ' },
    });
    await app.inject({ method: 'GET', url: '/api/v1/search', query: { q: 'suggestix beta' } });

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search/suggest',
      query: { q: 'suggestix' },
    });
    expect(res.statusCode).toBe(200);
    const { queries } = res.json();
    expect(queries[0]).toBe('suggestix alpha'); // 2× gesucht → vor 1× gesucht
    expect(queries).toContain('suggestix beta');
  });

  it('Suchen ohne Treffer werden nicht getrackt', async () => {
    await app.inject({ method: 'GET', url: '/api/v1/search', query: { q: 'xqzweltraumgurke' } });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search/suggest',
      query: { q: 'xqzweltraum' },
    });
    expect(res.json().queries).toEqual([]);
  });

  it('ohne q kommen die Top-Queries (und keine Kanäle)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/search/suggest' });
    expect(res.statusCode).toBe(200);
    const { queries, channels } = res.json();
    expect(channels).toEqual([]);
    expect(queries.length).toBeLessThanOrEqual(8);
    expect(queries).toContain('suggestix alpha');
    // Häufigkeit gewinnt auch in der Top-Liste
    expect(queries.indexOf('suggestix alpha')).toBeLessThan(queries.indexOf('suggestix beta'));
  });

  it('liefert zu q passende Kanäle mit avatarUrl-Feld', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/search/suggest',
      query: { q: 'astronomie' },
    });
    const { channels } = res.json();
    const hit = channels.find((c: { name: string }) => c.name === 'Astronomie Deluxe');
    expect(hit).toBeDefined();
    expect(Object.keys(hit).sort()).toEqual(['avatarUrl', 'handle', 'id', 'name']);
    expect(hit.avatarUrl).toBeNull();
    expect(hit.handle).toBe('astronomie-deluxe');
  });
});

describe('Suchfilter (Dauer/Datum/Kategorie)', () => {
  let kurzId: string;
  let langId: string;
  let altId: string;

  async function searchIds(qs: string): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: `/api/v1/search?q=Filtertest${qs}` });
    expect(res.statusCode).toBe(200);
    return res.json().items.map((v: { id: string }) => v.id);
  }

  beforeAll(async () => {
    kurzId = await createReadyVideo('Filtertest kurz');
    langId = await createReadyVideo('Filtertest lang');
    altId = await createReadyVideo('Filtertest alt');
    const { db } = await import('../src/db/index.js');
    const { videos, videoCategories } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ durationSeconds: 120 }).where(eq(videos.id, kurzId));
    await db.update(videos).set({ durationSeconds: 1500 }).where(eq(videos.id, langId));
    await db
      .update(videos)
      .set({ durationSeconds: 300, publishedAt: Date.now() - 60 * 24 * 60 * 60 * 1000 })
      .where(eq(videos.id, altId));
    // Kategorie direkt anlegen und dem kurzen Video zuweisen
    await db.insert(videoCategories).values({
      id: 'cat-filtertest',
      slug: 'filtertest-musik',
      name: 'Musik',
      position: 0,
      createdAt: Date.now(),
    });
    await db.update(videos).set({ categoryId: 'cat-filtertest' }).where(eq(videos.id, kurzId));
  });

  it('duration filtert nach Dauer-Klassen', async () => {
    const kurz = await searchIds('&duration=kurz');
    expect(kurz).toContain(kurzId);
    expect(kurz).not.toContain(langId);
    const lang = await searchIds('&duration=lang');
    expect(lang).toContain(langId);
    expect(lang).not.toContain(kurzId);
  });

  it('date filtert nach Upload-Zeitraum', async () => {
    const woche = await searchIds('&date=woche');
    expect(woche).toContain(kurzId);
    expect(woche).not.toContain(altId);
    const jahr = await searchIds('&date=jahr');
    expect(jahr).toContain(altId); // 2 Monate alt → im Jahr enthalten
  });

  it('category filtert nach Kategorie-Slug (unbekannt ⇒ leer)', async () => {
    const musik = await searchIds('&category=filtertest-musik');
    expect(musik).toContain(kurzId);
    expect(musik).not.toContain(langId);
    expect(await searchIds('&category=gibtsnicht')).toHaveLength(0);
  });
});

describe('Föderierte Shorts im Swipe-Feed (Admin-Setting)', () => {
  let remoteShortId: string;

  async function feedIdsQ(qs: string): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/feed?type=short${qs}` });
    expect(res.statusCode).toBe(200);
    return res.json().items.map((v: { id: string }) => v.id);
  }

  beforeAll(async () => {
    const { db } = await import('../src/db/index.js');
    const { remoteActors, remoteVideos } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    const actorId = uuidv7();
    await db.insert(remoteActors).values({
      id: actorId,
      uri: 'https://peertube.example/ap/channels/demo',
      handle: 'demo@peertube.example',
      domain: 'peertube.example',
      name: 'Demo-Kanal',
      inboxUrl: 'https://peertube.example/inbox',
      createdAt: Date.now(),
    });
    remoteShortId = uuidv7();
    await db.insert(remoteVideos).values({
      id: remoteShortId,
      remoteActorId: actorId,
      uri: 'https://peertube.example/videos/1',
      title: 'Remote Short',
      isShort: true,
      hlsUrl: 'https://peertube.example/streams/1/master.m3u8',
      watchUrl: 'https://peertube.example/w/1',
      publishedAt: Date.now(),
      createdAt: Date.now(),
    });
  });

  it('Setting aus: keine Remote-Shorts im Feed', async () => {
    expect(await feedIdsQ('&browse=1')).not.toContain(remoteShortId);
  });

  it('Setting an: Remote-Short erscheint im Swipe-Feed (browse=1), nicht in der Discovery-Reihe', async () => {
    const { updateSettings } = await import('../src/services/settings.js');
    await updateSettings({ remoteShortsInFeed: true });

    const swipe = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&browse=1',
    });
    const items = swipe.json().items as { id: string; remote?: boolean; hlsUrl: string | null }[];
    const remote = items.find((v) => v.id === remoteShortId);
    expect(remote).toBeDefined();
    expect(remote!.remote).toBe(true);
    expect(remote!.hlsUrl).toContain('peertube.example');

    // Startseiten-Reihe (ohne browse) bleibt rein lokal
    expect(await feedIdsQ('')).not.toContain(remoteShortId);

    await updateSettings({ remoteShortsInFeed: false });
  });

  // Angemeldete Zuschauer laufen über rankedFeed statt über die chronologische
  // Beimischung der Route — ein eigener Pfad, der eigens abgesichert sein will.
  async function feedIdsAuth(qs: string): Promise<{ id: string; remote?: boolean }[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/feed?type=short${qs}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json().items as { id: string; remote?: boolean }[];
  }

  it('Eingeloggt, Setting an: föderierter Short wird ins Ranking gemischt', async () => {
    const { updateSettings } = await import('../src/services/settings.js');
    await updateSettings({ remoteShortsInFeed: true });

    const items = await feedIdsAuth('&browse=1');
    const remote = items.find((v) => v.id === remoteShortId);
    expect(remote).toBeDefined();
    expect(remote!.remote).toBe(true);
    // Genau EINMAL — die Route darf nicht zusätzlich einstreuen, sonst stünde
    // derselbe Short doppelt auf der Seite.
    expect(items.filter((v) => v.id === remoteShortId)).toHaveLength(1);

    // Die Discovery-Reihe der Startseite (ohne browse) bleibt rein lokal.
    expect((await feedIdsAuth('')).map((v) => v.id)).not.toContain(remoteShortId);

    await updateSettings({ remoteShortsInFeed: false });
  });

  it('Eingeloggt, Setting aus: nichts Föderiertes im Feed', async () => {
    const items = await feedIdsAuth('&browse=1');
    expect(items.map((v) => v.id)).not.toContain(remoteShortId);
    expect(items.some((v) => v.remote)).toBe(false);
  });
});
