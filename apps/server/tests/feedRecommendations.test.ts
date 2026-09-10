import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Empfehlungs-Maschine: mengenbasierte Paginierung (keine Duplikate), Cooldown
// für Gesehenes/Weggewischtes und das gewichtete Interessenprofil aus
// Kategorien, Tags und Kanälen.

let app: FastifyInstance;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannel(cookie: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json()[0].id as string;
}

async function makeVideo(
  cookie: string,
  channelId: string,
  title: string,
  opts: {
    isShort?: boolean;
    publishedAt?: number;
    categoryId?: string;
    tags?: string[];
  } = {},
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
      durationSeconds: opts.isShort ? 30 : 120,
      isShort: opts.isShort ?? false,
      categoryId: opts.categoryId ?? null,
    })
    .where(eq(videos.id, id));
  if (opts.tags?.length) {
    const { setVideoTags } = await import('../src/services/videos.js');
    await setVideoTags(id, opts.tags);
  }
  return id;
}

async function userIdByEmail(email: string): Promise<string> {
  const { db } = await import('../src/db/index.js');
  const { users } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  return (await db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;
}

type FeedPage = {
  items: { id: string; channel: { id: string } }[];
  nextCursor: number | null;
  session?: string;
  channelCursor?: number | null;
};

async function shortsPage(
  cookie: string | null,
  opts: {
    limit?: number;
    page?: number;
    session?: string;
    channel?: string;
    channelSort?: 'newest' | 'popular' | 'oldest';
    channelAnchor?: string;
    channelCursor?: number | null;
  } = {},
): Promise<FeedPage> {
  const query = new URLSearchParams({
    type: 'short',
    browse: '1',
    limit: String(opts.limit ?? 24),
  });
  if (opts.page) query.set('page', String(opts.page));
  if (opts.session) query.set('session', opts.session);
  if (opts.channel) query.set('channel', opts.channel);
  if (opts.channelSort) query.set('channelSort', opts.channelSort);
  if (opts.channelAnchor) query.set('channelAnchor', opts.channelAnchor);
  if (opts.channelCursor != null) query.set('channelCursor', String(opts.channelCursor));
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/videos/feed?${query.toString()}`,
    headers: cookie ? { cookie } : {},
  });
  expect(res.statusCode).toBe(200);
  return res.json() as FeedPage;
}

async function engage(
  cookie: string,
  events: {
    videoId: string;
    dwellMs: number;
    playedMs?: number;
    loops?: number;
    durationSeconds?: number;
  }[],
): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/feed/engagement',
    headers: { cookie },
    payload: { events },
  });
  expect(res.statusCode).toBe(200);
}

async function channelHandle(cookie: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json()[0].handle as string;
}

async function interestRows(
  userId: string,
  kind: 'tag' | 'category' | 'channel',
): Promise<{ refId: string; weight: number }[]> {
  const { db } = await import('../src/db/index.js');
  const { userInterests } = await import('../src/db/schema.js');
  const { and, eq } = await import('drizzle-orm');
  return db
    .select({ refId: userInterests.refId, weight: userInterests.weight })
    .from(userInterests)
    .where(and(eq(userInterests.userId, userId), eq(userInterests.kind, kind)))
    .all();
}

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

describe('Mengenbasierte Paginierung: keine Duplikate, keine Auslassungen', () => {
  let cookie: string;
  const all: string[] = [];

  beforeAll(async () => {
    const creator = await register('pager-creator@reco.de', 'PagerCreator');
    cookie = await register('pager@reco.de', 'Pager');
    const channel = await myChannel(creator);
    const t = Date.now();
    for (let i = 0; i < 30; i++) {
      all.push(
        await makeVideo(creator, channel, `Paged Short ${i}`, {
          isShort: true,
          publishedAt: t - i * 1000,
        }),
      );
    }
  });

  it('drei Seiten einer Sitzung sind paarweise disjunkt und vollständig', async () => {
    const p1 = await shortsPage(cookie, { limit: 10 });
    expect(p1.items).toHaveLength(10);
    expect(p1.session).toBeTruthy();

    const p2 = await shortsPage(cookie, { limit: 10, page: 2, session: p1.session });
    const p3 = await shortsPage(cookie, { limit: 10, page: 3, session: p2.session });

    const ids = [...p1.items, ...p2.items, ...p3.items].map((v) => v.id);
    // Kern der Regression: früher würfelte jeder Request neu und schnitt dann
    // per OFFSET hinein — Duplikate waren garantiert.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(30);
    // Alle 30 Shorts wurden ausgeliefert, keiner übersprungen
    expect(new Set(ids)).toEqual(new Set(all));
  });

  it('dieselbe Seite erneut anzufragen liefert exakt dieselben Items', async () => {
    const fresh = await register('replay@reco.de', 'Replay');
    const p1 = await shortsPage(fresh, { limit: 8 });
    const p2a = await shortsPage(fresh, { limit: 8, page: 2, session: p1.session });
    const p2b = await shortsPage(fresh, { limit: 8, page: 2, session: p1.session });
    expect(p2b.items.map((v) => v.id)).toEqual(p2a.items.map((v) => v.id));
  });

  it('erschöpfte Sitzung rotiert, statt einen leeren Feed zu liefern', async () => {
    const fresh = await register('endless@reco.de', 'Endless');
    let page = await shortsPage(fresh, { limit: 12 });
    let session = page.session;
    for (let i = 2; i <= 5; i++) {
      page = await shortsPage(fresh, { limit: 12, page: i, session });
      session = page.session;
      expect(page.items.length).toBeGreaterThan(0);
    }
  });
});

describe('Auslieferungs-Gedächtnis: Weggewischtes kommt nicht sofort wieder', () => {
  let cookie: string;
  let email: string;

  beforeAll(async () => {
    const creator = await register('cool-creator@reco.de', 'CoolCreator');
    email = 'cool@reco.de';
    cookie = await register(email, 'Cool');
    const channel = await myChannel(creator);
    const t = Date.now();
    for (let i = 0; i < 12; i++) {
      await makeVideo(creator, channel, `Cooldown Short ${i}`, {
        isShort: true,
        publishedAt: t - i * 1000,
      });
    }
  });

  it('ein weggewischter Short fehlt auf der Folgeseite', async () => {
    const p1 = await shortsPage(cookie, { limit: 4 });
    const skipped = p1.items[0]!.id;
    await engage(cookie, [
      { videoId: skipped, dwellMs: 600, playedMs: 400, loops: 0, durationSeconds: 30 },
    ]);
    const p2 = await shortsPage(cookie, { limit: 4, page: 2, session: p1.session });
    expect(p2.items.map((v) => v.id)).not.toContain(skipped);
  });

  it('ein gerade ausgelieferter Short steht auch in einer NEUEN Sitzung hinten', async () => {
    const p1 = await shortsPage(cookie, { limit: 3 });
    const served = p1.items.map((v) => v.id);
    // Neue Sitzung (eigene ID) → Sitzungs-Exklusion greift nicht mehr, aber der
    // 6-Stunden-Cooldown hält das gerade Gezeigte draußen, solange es Alternativen gibt.
    const fresh = await shortsPage(cookie, { limit: 3, session: 'session-neu-1' });
    for (const id of fresh.items.map((v) => v.id)) expect(served).not.toContain(id);
  });

  it('nach 8 Tagen ist die Wiedervorlage-Pause vorbei', async () => {
    // Eigener Kanal mit genau zwei gleich alten Shorts: danach unterscheidet die
    // beiden NUR noch die Pause — kein Zufall, kein Interesse, keine Frische.
    const creator = await register('aged-creator@reco.de', 'AgedCreator');
    const agedEmail = 'aged@reco.de';
    const agedCookie = await register(agedEmail, 'Aged');
    const channel = await myChannel(creator);
    const published = Date.now();
    const alt = await makeVideo(creator, channel, 'Aged Alt', {
      isShort: true,
      publishedAt: published,
    });
    const neu = await makeVideo(creator, channel, 'Aged Neu', {
      isShort: true,
      publishedAt: published,
    });
    await shortsPage(agedCookie, { limit: 50 });
    // BEIDE wirklich anschauen (nicht nur ausliefern) → beide bekommen eine Pause
    await engage(agedCookie, [
      { videoId: alt, dwellMs: 5000, playedMs: 4000, durationSeconds: 30 },
      { videoId: neu, dwellMs: 5000, playedMs: 4000, durationSeconds: 30 },
    ]);

    const userId = await userIdByEmail(agedEmail);
    const { db } = await import('../src/db/index.js');
    const { feedImpressions } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const long = Date.now() - 8 * 86_400_000;
    await db
      .update(feedImpressions)
      .set({ lastSeenAt: long })
      .where(and(eq(feedImpressions.userId, userId), eq(feedImpressions.itemId, alt)));

    const again = await shortsPage(agedCookie, { limit: 50, session: 'aged-neu' });
    const ids = again.items.map((v) => v.id);
    expect(ids).toContain(alt);
    // Die abgelaufene Pause stellt „alt" wieder vor den gerade gesehenen Short.
    expect(ids.indexOf(alt)).toBeLessThan(ids.indexOf(neu));
  });

  it('nur AUSGELIEFERT verbrennt nichts — nur was wirklich gesehen wurde', async () => {
    const creator = await register('burn-creator@reco.de', 'BurnCreator');
    const burnEmail = 'burn@reco.de';
    const burnCookie = await register(burnEmail, 'Burn');
    const ch = await myChannel(creator);
    const t = Date.now();
    for (let i = 0; i < 6; i++) {
      await makeVideo(creator, ch, `Burn ${i}`, { isShort: true, publishedAt: t - i * 1000 });
    }
    const page = await shortsPage(burnCookie, { limit: 20 });
    // Nur die ersten drei werden wirklich angewischt
    await engage(
      burnCookie,
      page.items.slice(0, 3).map((v) => ({
        videoId: v.id,
        dwellMs: 900,
        playedMs: 500,
        durationSeconds: 30,
      })),
    );
    const userId = await userIdByEmail(burnEmail);
    const { db } = await import('../src/db/index.js');
    const { feedImpressions } = await import('../src/db/schema.js');
    const { and, count, eq, isNotNull } = await import('drizzle-orm');
    const seen = await db
      .select({ n: count() })
      .from(feedImpressions)
      .where(and(eq(feedImpressions.userId, userId), isNotNull(feedImpressions.lastSeenAt)))
      .get();
    // Eine ganze Seite wurde ausgeliefert, aber nur drei Items gelten als gesehen.
    expect(seen?.n).toBe(3);
  });

  it('Durchflug beim Scrollen (< 0,4 s) zählt nicht als gesehen', async () => {
    const creator = await register('glance-creator@reco.de', 'GlanceCreator');
    const glanceEmail = 'glance@reco.de';
    const glanceCookie = await register(glanceEmail, 'Glance');
    const ch = await myChannel(creator);
    const video = await makeVideo(creator, ch, 'Glance Short', { isShort: true });
    await shortsPage(glanceCookie, { limit: 50 });
    await engage(glanceCookie, [
      { videoId: video, dwellMs: 200, playedMs: 0, durationSeconds: 30 },
    ]);
    const userId = await userIdByEmail(glanceEmail);
    const { db } = await import('../src/db/index.js');
    const { feedImpressions } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const row = await db
      .select({ lastSeenAt: feedImpressions.lastSeenAt, outcome: feedImpressions.outcome })
      .from(feedImpressions)
      .where(and(eq(feedImpressions.userId, userId), eq(feedImpressions.itemId, video)))
      .get();
    expect(row?.lastSeenAt).toBeNull();
    expect(row?.outcome).toBe('none');
  });

  it('schnelles Weiterwischen wird als „kein Interesse" verbucht', async () => {
    const creator = await register('skip-creator@reco.de', 'SkipCreator');
    const skipEmail = 'skip@reco.de';
    const skipCookie = await register(skipEmail, 'Skip');
    const ch = await myChannel(creator);
    const video = await makeVideo(creator, ch, 'Skip Short', { isShort: true, tags: ['wegwisch'] });
    await shortsPage(skipCookie, { limit: 50 });
    await engage(skipCookie, [
      { videoId: video, dwellMs: 800, playedMs: 400, durationSeconds: 30 },
    ]);
    const userId = await userIdByEmail(skipEmail);
    const { db } = await import('../src/db/index.js');
    const { feedImpressions } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const row = await db
      .select({ outcome: feedImpressions.outcome, lastSeenAt: feedImpressions.lastSeenAt })
      .from(feedImpressions)
      .where(and(eq(feedImpressions.userId, userId), eq(feedImpressions.itemId, video)))
      .get();
    expect(row?.outcome).toBe('skip');
    expect(row?.lastSeenAt).not.toBeNull();
    // …und schlägt negativ aufs Profil durch (Kanal UND Tag)
    expect(
      (await interestRows(userId, 'channel')).find((r) => r.refId === ch)?.weight,
    ).toBeLessThan(0);
    expect((await interestRows(userId, 'tag')).every((r) => r.weight < 0)).toBe(true);
  });

  it('Verlauf löschen räumt das Gedächtnis mit ab', async () => {
    const userId = await userIdByEmail(email);
    await shortsPage(cookie, { limit: 5 });
    const res = await app.inject({ method: 'DELETE', url: '/api/v1/history', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const { db } = await import('../src/db/index.js');
    const { feedImpressions } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const rows = await db
      .select({ itemId: feedImpressions.itemId })
      .from(feedImpressions)
      .where(eq(feedImpressions.userId, userId))
      .all();
    expect(rows).toHaveLength(0);
  });

  it('Gäste bekommen 200 auf /feed/engagement, ohne dass etwas geschrieben wird', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/feed/engagement',
      payload: { events: [{ videoId: 'egal', dwellMs: 100 }] },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe('Interessenprofil aus Kategorien, Tags und Kanälen', () => {
  const catFitness = 'reco-cat-fitness';
  const catKochen = 'reco-cat-kochen';

  beforeAll(async () => {
    const { db } = await import('../src/db/index.js');
    const { videoCategories } = await import('../src/db/schema.js');
    await db.insert(videoCategories).values([
      { id: catFitness, slug: 'reco-fitness', name: 'Fitness', position: 0, createdAt: Date.now() },
      { id: catKochen, slug: 'reco-kochen', name: 'Kochen', position: 1, createdAt: Date.now() },
    ]);
  });

  it('ein Like schreibt Kanal-, Kategorie- und Tag-Gewichte fort', async () => {
    const creator = await register('sig-creator@reco.de', 'SigCreator');
    const email = 'sig@reco.de';
    const cookie = await register(email, 'Sig');
    const channel = await myChannel(creator);
    const video = await makeVideo(creator, channel, 'Signal Video', {
      categoryId: catFitness,
      tags: ['hantel', 'ausdauer'],
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${video}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const userId = await userIdByEmail(email);
    expect((await interestRows(userId, 'channel')).find((r) => r.refId === channel)?.weight).toBe(
      1200,
    );
    expect(
      (await interestRows(userId, 'category')).find((r) => r.refId === catFitness)?.weight,
    ).toBe(900);
    const tagWeights = await interestRows(userId, 'tag');
    expect(tagWeights).toHaveLength(2);
    // Zwei Tags → je 600 * 2 / 3 = 400 (ein einzelner Tag wäre spezifischer)
    for (const row of tagWeights) expect(row.weight).toBe(400);
  });

  it('ein Dislike setzt das Kanalgewicht ins Negative', async () => {
    const creator = await register('neg-creator@reco.de', 'NegCreator');
    const email = 'neg@reco.de';
    const cookie = await register(email, 'Neg');
    const channel = await myChannel(creator);
    const video = await makeVideo(creator, channel, 'Neg Video');
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${video}/reaction`,
      headers: { cookie },
      payload: { type: 'dislike' },
    });
    const userId = await userIdByEmail(email);
    const weight = (await interestRows(userId, 'channel')).find((r) => r.refId === channel)?.weight;
    expect(weight).toBeLessThan(0);
  });

  it('Kategorie-Interesse hebt Shorts FREMDER Kanäle nach vorne', async () => {
    const a = await register('cat-a@reco.de', 'CatA');
    const b = await register('cat-b@reco.de', 'CatB');
    const c = await register('cat-c@reco.de', 'CatC');
    const cookie = await register('cat-viewer@reco.de', 'CatViewer');
    const chA = await myChannel(a);
    const chB = await myChannel(b);
    const chC = await myChannel(c);
    const t = Date.now();
    const liked = await makeVideo(a, chA, 'Cat Liked', {
      isShort: true,
      categoryId: catFitness,
      publishedAt: t - 3000,
    });
    const sameCategory = await makeVideo(b, chB, 'Cat Same', {
      isShort: true,
      categoryId: catFitness,
      publishedAt: t - 2000,
    });
    // Neuestes Short OHNE Signal — der Kategorie-Bonus muss die Chronologie schlagen.
    const noSignal = await makeVideo(c, chC, 'Cat None', {
      isShort: true,
      categoryId: catKochen,
      publishedAt: t,
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${liked}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const page = await shortsPage(cookie, { limit: 50 });
    const ids = page.items.map((v) => v.id);
    expect(ids).toContain(sameCategory);
    expect(ids).toContain(noSignal);
    expect(ids.indexOf(sameCategory)).toBeLessThan(ids.indexOf(noSignal));
  });

  it('Tag-Interesse wirkt ohne Kanal- oder Kategorie-Überschneidung', async () => {
    const a = await register('tag-a@reco.de', 'TagA');
    const b = await register('tag-b@reco.de', 'TagB');
    const c = await register('tag-c@reco.de', 'TagC');
    const cookie = await register('tag-viewer@reco.de', 'TagViewer');
    const chA = await myChannel(a);
    const chB = await myChannel(b);
    const chC = await myChannel(c);
    const t = Date.now();
    const liked = await makeVideo(a, chA, 'Tag Liked', {
      isShort: true,
      tags: ['bouldern'],
      publishedAt: t - 3000,
    });
    const sameTag = await makeVideo(b, chB, 'Tag Same', {
      isShort: true,
      tags: ['bouldern'],
      publishedAt: t - 2000,
    });
    const otherTag = await makeVideo(c, chC, 'Tag Other', {
      isShort: true,
      tags: ['briefmarken'],
      publishedAt: t,
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${liked}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const ids = (await shortsPage(cookie, { limit: 50 })).items.map((v) => v.id);
    expect(ids.indexOf(sameTag)).toBeLessThan(ids.indexOf(otherTag));
  });

  it('„Für dich" hebt ein Video eines NICHT abonnierten Kanals per Tag-Interesse', async () => {
    const a = await register('home-a@reco.de', 'HomeA');
    const b = await register('home-b@reco.de', 'HomeB');
    const c = await register('home-c@reco.de', 'HomeC');
    const cookie = await register('home-viewer@reco.de', 'HomeViewer');
    const chA = await myChannel(a);
    const chB = await myChannel(b);
    const chC = await myChannel(c);
    const t = Date.now();
    const liked = await makeVideo(a, chA, 'Home Liked', {
      tags: ['segeln'],
      publishedAt: t - 3000,
    });
    const sameTag = await makeVideo(b, chB, 'Home SameTag', {
      tags: ['segeln'],
      publishedAt: t - 2000,
    });
    const unrelated = await makeVideo(c, chC, 'Home Unrelated', {
      tags: ['buchhaltung'],
      publishedAt: t,
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${liked}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=video&feed=fuer-dich&limit=50',
      headers: { cookie },
    });
    const ids = (res.json().items as { id: string }[]).map((v) => v.id);
    // Kanal B ist weder abonniert noch geliked — früher war er gar nicht erst Kandidat.
    expect(ids).toContain(sameTag);
    expect(ids.indexOf(sameTag)).toBeLessThan(ids.indexOf(unrelated));
  });

  it('Ausblenden bleibt hart: hohes Interesse hebelt hiddenFeed nicht aus', async () => {
    const creator = await register('hide-creator@reco.de', 'HideCreator');
    const cookie = await register('hide-viewer@reco.de', 'HideViewer');
    const channel = await myChannel(creator);
    const liked = await makeVideo(creator, channel, 'Hide Liked', {
      isShort: true,
      categoryId: catKochen,
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${liked}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const hide = await app.inject({
      method: 'POST',
      url: '/api/v1/users/me/hidden-feed',
      headers: { cookie },
      payload: { kind: 'category', value: catKochen },
    });
    expect(hide.statusCode).toBe(200);
    const ids = (await shortsPage(cookie, { limit: 50, session: 'hide-1' })).items.map((v) => v.id);
    expect(ids).not.toContain(liked);
  });

  it('„Empfehlungen zurücksetzen" leert Profil und Gedächtnis', async () => {
    const creator = await register('reset-creator@reco.de', 'ResetCreator');
    const email = 'reset@reco.de';
    const cookie = await register(email, 'Reset');
    const channel = await myChannel(creator);
    const video = await makeVideo(creator, channel, 'Reset Video', { isShort: true });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${video}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    await shortsPage(cookie, { limit: 5 });
    const userId = await userIdByEmail(email);
    expect((await interestRows(userId, 'channel')).length).toBeGreaterThan(0);

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/users/me/interests',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(await interestRows(userId, 'channel')).toHaveLength(0);
  });
});

describe('Kanal-Einstieg: erst den Kanal durchspielen, dann Empfehlungen', () => {
  let creator: string;
  let handle: string;
  const channelShorts: string[] = [];

  beforeAll(async () => {
    creator = await register('scope-creator@reco.de', 'ScopeCreator');
    handle = await channelHandle(creator);
    const channel = await myChannel(creator);
    const other = await register('scope-other@reco.de', 'ScopeOther');
    const otherChannel = await myChannel(other);
    const t = Date.now();
    // 5 Shorts auf dem Ziel-Kanal, 20 auf einem anderen (der Fremd-Kanal ist
    // NEUER — ohne Kanal-Kontext stünde er also vorne).
    for (let i = 0; i < 5; i++) {
      channelShorts.push(
        await makeVideo(creator, channel, `Scope Own ${i}`, {
          isShort: true,
          publishedAt: t - 100_000 - i * 1000,
        }),
      );
    }
    for (let i = 0; i < 20; i++) {
      await makeVideo(other, otherChannel, `Scope Other ${i}`, {
        isShort: true,
        publishedAt: t - i * 1000,
      });
    }
  });

  it('Seite 1 beginnt mit den Shorts des Kanals, füllt danach mit Empfehlungen auf', async () => {
    const cookie = await register('scope-viewer@reco.de', 'ScopeViewer');
    const page = await shortsPage(cookie, { limit: 10, channel: handle });
    const ids = page.items.map((v) => v.id);
    expect(ids).toHaveLength(10);
    // Die ersten fünf sind genau die Kanal-Shorts …
    expect(new Set(ids.slice(0, 5))).toEqual(new Set(channelShorts));
    // … danach kommt Fremdes, keine Wiederholung.
    for (const id of ids.slice(5)) expect(channelShorts).not.toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('ist der Kanal durchgespielt, läuft der Feed normal weiter', async () => {
    const cookie = await register('scope-viewer2@reco.de', 'ScopeViewer2');
    const p1 = await shortsPage(cookie, { limit: 5, channel: handle });
    expect(new Set(p1.items.map((v) => v.id))).toEqual(new Set(channelShorts));
    // Seite 2 hat aus dem Kanal nichts mehr übrig → reine Empfehlungen
    const p2 = await shortsPage(cookie, {
      limit: 5,
      page: 2,
      session: p1.session,
      channel: handle,
    });
    expect(p2.items).toHaveLength(5);
    for (const v of p2.items) expect(channelShorts).not.toContain(v.id);
  });

  it('der Kanal-Vorrang gilt auch, wenn die Shorts kürzlich schon im Feed waren', async () => {
    const cookie = await register('scope-viewer3@reco.de', 'ScopeViewer3');
    // Erst normal stöbern (die Kanal-Shorts landen dabei im Gedächtnis) …
    await shortsPage(cookie, { limit: 30 });
    // … der gezielte Kanal-Einstieg ignoriert den Cooldown trotzdem.
    const page = await shortsPage(cookie, { limit: 5, session: 'scope-neu', channel: handle });
    expect(new Set(page.items.map((v) => v.id))).toEqual(new Set(channelShorts));
  });

  it('Gäste bekommen im Kanal-Einstieg dieselbe Reihenfolge', async () => {
    const page = await shortsPage(null, { limit: 8, channel: handle });
    const ids = page.items.map((v) => v.id);
    expect(new Set(ids.slice(0, 5))).toEqual(new Set(channelShorts));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('Kanal-Lauf: der GANZE Kanal, in der Reihenfolge der Kanalseite', () => {
  // Der Regressionsfall aus der Praxis: Ein Kanal mit deutlich mehr Shorts, als
  // auf eine Seite passen. Früher zog der Kanal-Vorrang seine Kandidaten aus
  // demselben Ranking wie der übrige Feed — mit Sitzungs-Sperre, Cooldowns und
  // Zufall. Wer den Kanal vor einer Stunde schon im Feed hatte, war nach ein
  // paar Wischern zurück im globalen Zufallsfeed, obwohl der halbe Kanal noch
  // offen war. Jetzt läuft der Kanal-Teil positionsbasiert über die Liste der
  // Kanalseite.
  let handle: string;
  /** Shorts des Ziel-Kanals in Anlage-Reihenfolge (ältestes zuerst). */
  const own: string[] = [];
  /** Dieselben Shorts so, wie die Kanalseite sie zeigt (neueste zuerst). */
  let newestFirst: string[] = [];

  beforeAll(async () => {
    const creator = await register('run-creator@reco.de', 'RunCreator');
    handle = await channelHandle(creator);
    const channel = await myChannel(creator);
    const other = await register('run-other@reco.de', 'RunOther');
    const otherChannel = await myChannel(other);
    const t = Date.now();
    for (let i = 0; i < 12; i++) {
      own.push(
        await makeVideo(creator, channel, `Run Own ${i}`, {
          isShort: true,
          publishedAt: t - 100_000 - i * 1000,
        }),
      );
    }
    newestFirst = [...own].reverse();
    // Der Fremd-Kanal ist NEUER und zahlreicher — ohne Kanal-Lauf stünde er vorn.
    for (let i = 0; i < 20; i++) {
      await makeVideo(other, otherChannel, `Run Other ${i}`, {
        isShort: true,
        publishedAt: t - i * 1000,
      });
    }
  });

  /**
   * Kanal-Lauf Seite für Seite abwischen, bis der Server ihn für beendet
   * erklärt, und dabei genau den Kanal-Teil jeder Seite einsammeln.
   *
   * Wie viele Einträge das sind, sagt der Cursor selbst (Differenz zur
   * Vorseite) — NICHT „alles, was aus dem Kanal stammt". Hinter dem Lauf füllen
   * Empfehlungen auf, und die dürfen durchaus auch mal ein Short desselben
   * Kanals enthalten; das gehört dann nicht mehr zum Lauf.
   */
  async function walk(
    cookie: string | null,
    opts: { limit: number; anchor?: string; sort?: 'newest' | 'popular' | 'oldest' },
  ): Promise<{ fromChannel: string[]; pages: number }> {
    // Der Anker läuft bereits — er ist nicht Teil des Laufs.
    const runLength = own.length - (opts.anchor ? 1 : 0);
    const fromChannel: string[] = [];
    let session: string | undefined;
    let cursor: number | null | undefined;
    let pages = 0;
    for (let p = 1; p <= 12; p++) {
      const page = await shortsPage(cookie, {
        limit: opts.limit,
        page: p,
        session,
        channel: handle,
        channelSort: opts.sort,
        channelAnchor: opts.anchor,
        channelCursor: cursor,
      });
      pages = p;
      session = page.session;
      const before = cursor ?? 0;
      const next = page.channelCursor ?? null;
      fromChannel.push(...page.items.slice(0, (next ?? runLength) - before).map((v) => v.id));
      cursor = next;
      if (cursor === null) break;
    }
    return { fromChannel, pages };
  }

  it('läuft über mehrere Seiten durch den ganzen Kanal — trotz frischem Gedächtnis', async () => {
    const cookie = await register('run-viewer@reco.de', 'RunViewer');
    // Erst normal stöbern: Damit liegen die Kanal-Shorts im Auslieferungs-
    // Gedächtnis. Genau daran ist der Kanal-Lauf früher abgerissen.
    await shortsPage(cookie, { limit: 30 });
    const { fromChannel } = await walk(cookie, { limit: 5 });
    // Alle zwölf, in genau der Reihenfolge der Kanalseite, ohne Wiederholung.
    expect(fromChannel).toEqual(newestFirst);
  });

  it('beginnt hinter dem angetippten Short und läuft am Listenende um', async () => {
    const cookie = await register('run-viewer2@reco.de', 'RunViewer2');
    const anchor = newestFirst[3];
    const { fromChannel } = await walk(cookie, { limit: 4, anchor });
    // Der Anker läuft bereits — er gehört nicht in den Lauf.
    expect(fromChannel).not.toContain(anchor);
    // Erst der Rest der Liste, danach umlaufend der Anfang: So bekommt man
    // wirklich ALLE Shorts des Kanals, egal wo man eingestiegen ist.
    expect(fromChannel).toEqual([...newestFirst.slice(4), ...newestFirst.slice(0, 3)]);
  });

  it('übernimmt die Sortierung der Kanalseite', async () => {
    const cookie = await register('run-viewer3@reco.de', 'RunViewer3');
    const { fromChannel } = await walk(cookie, { limit: 6, sort: 'oldest' });
    expect(fromChannel).toEqual(own);
  });

  it('meldet mit channelCursor: null, dass der Kanal durch ist', async () => {
    const cookie = await register('run-viewer4@reco.de', 'RunViewer4');
    const p1 = await shortsPage(cookie, { limit: 12, channel: handle });
    expect(p1.items.slice(0, 12).map((v) => v.id)).toEqual(newestFirst);
    expect(p1.channelCursor).toBeNull();
    // Danach ist der Kanal-Kontext verbraucht: Der Client schickt ihn nicht mehr
    // mit, und Seite 2 sind reine Empfehlungen.
    const p2 = await shortsPage(cookie, { limit: 12, page: 2, session: p1.session });
    for (const v of p2.items) expect(own).not.toContain(v.id);
  });

  it('auch Gäste laufen den ganzen Kanal durch', async () => {
    const { fromChannel } = await walk(null, { limit: 5 });
    expect(fromChannel).toEqual(newestFirst);
  });
});

describe('Gäste-Feed rotiert und respektiert das Client-Gedächtnis', () => {
  async function guestPage(exclude: string[] = [], limit = 12): Promise<string[]> {
    const query = new URLSearchParams({ type: 'short', browse: '1', limit: String(limit) });
    if (exclude.length > 0) query.set('exclude', exclude.join(','));
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/feed?${query.toString()}` });
    expect(res.statusCode).toBe(200);
    return (res.json().items as { id: string }[]).map((v) => v.id);
  }

  it('zwei Einstiege liefern nicht dieselbe Reihenfolge', async () => {
    // Ohne Konto gab es früher keinerlei Rotation: strikt chronologisch, also
    // bei JEDEM Einstieg exakt dieselben Shorts in exakt derselben Reihenfolge.
    const runs = await Promise.all([guestPage(), guestPage(), guestPage()]);
    const identisch = runs.every((r) => JSON.stringify(r) === JSON.stringify(runs[0]));
    expect(identisch).toBe(false);
  });

  it('bereits gesehene Shorts werden per exclude ausgelassen', async () => {
    const first = await guestPage();
    const second = await guestPage(first);
    for (const id of second) expect(first).not.toContain(id);
  });

  it('ist alles ausgeschlossen, wird trotzdem aufgefüllt statt leer zu bleiben', async () => {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const alle = await db
      .select({ id: videos.id })
      .from(videos)
      .where(and(eq(videos.isShort, true), eq(videos.visibility, 'public')))
      .all();
    const page = await guestPage(alle.map((v) => v.id).slice(0, 300));
    expect(page.length).toBeGreaterThan(0);
  });

  it('unbekannter Kanal-Parameter bricht den Feed nicht', async () => {
    const cookie = await register('scope-viewer4@reco.de', 'ScopeViewer4');
    const page = await shortsPage(cookie, { limit: 6, channel: 'gibt-es-nicht' });
    expect(page.items.length).toBe(6);
  });
});

describe('Kaltstart und Bestandsdaten', () => {
  it('ein frisch registrierter Nutzer bekommt sofort eine volle Seite', async () => {
    const cookie = await register('cold@reco.de', 'Cold');
    const page = await shortsPage(cookie, { limit: 10 });
    expect(page.items.length).toBe(10);
    expect(page.session).toBeTruthy();
  });

  it('Bestandsnutzer werden beim ersten Feed-Aufruf einmalig geseedet', async () => {
    const creator = await register('seed-creator@reco.de', 'SeedCreator');
    const email = 'seed@reco.de';
    const cookie = await register(email, 'Seed');
    const channel = await myChannel(creator);
    const video = await makeVideo(creator, channel, 'Seed Video', { isShort: true });
    const userId = await userIdByEmail(email);

    // Altdaten simulieren: Like vorhanden, Profil aber noch nie erzeugt.
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${video}/reaction`,
      headers: { cookie },
      payload: { type: 'like' },
    });
    const { db } = await import('../src/db/index.js');
    const { users, userInterests } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.delete(userInterests).where(eq(userInterests.userId, userId));
    await db.update(users).set({ interestsSeededAt: null }).where(eq(users.id, userId));

    await shortsPage(cookie, { limit: 5 });
    const afterFirst = (await interestRows(userId, 'channel')).find((r) => r.refId === channel);
    expect(afterFirst?.weight).toBe(1200);

    // Zweiter Aufruf darf die Gewichte NICHT erneut aufaddieren.
    await shortsPage(cookie, { limit: 5, session: 'seed-2' });
    const afterSecond = (await interestRows(userId, 'channel')).find((r) => r.refId === channel);
    expect(afterSecond?.weight).toBe(1200);
  });
});

describe('Ein Lieblingskanal darf den Shorts-Feed nicht kapern', () => {
  // Der Fall aus dem Alltag: Die Videos der Instanz tragen WEDER Kategorie NOCH
  // Tags (yt-dlp-Import setzt keine Kategorie) — dann ist der Kanal das einzige
  // Signal, das das Profil lernen kann. Ein abonnierter, oft gelikter Kanal
  // sortierte sich damit geschlossen nach vorne und belegte die ganze
  // Kandidatenmenge; die Seite bestand praktisch nur aus diesem Kanal.
  let cookie: string;
  let floodChannel: string;
  const floodShorts: string[] = [];

  beforeAll(async () => {
    const flood = await register('flood-creator@reco.de', 'FloodCreator');
    floodChannel = await myChannel(flood);
    const t = Date.now();
    for (let i = 0; i < 40; i++) {
      floodShorts.push(
        await makeVideo(flood, floodChannel, `Flood ${i}`, { isShort: true, publishedAt: t - i }),
      );
    }
    // Vier weitere Kanäle mit wenigen Shorts — ohne jedes Profilsignal.
    for (let c = 0; c < 4; c++) {
      const other = await register(`flood-other${c}@reco.de`, `FloodOther${c}`);
      const channel = await myChannel(other);
      for (let i = 0; i < 8; i++) {
        await makeVideo(other, channel, `FloodOther ${c}-${i}`, {
          isShort: true,
          publishedAt: t - 1000 - i,
        });
      }
    }

    cookie = await register('flood-viewer@reco.de', 'FloodViewer');
    // Starkes Kanalsignal: Abo + fünf Likes (ohne Kategorie/Tags gibt es sonst nichts).
    await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/channel',
      headers: { cookie },
      payload: { channelId: floodChannel },
    });
    for (const id of floodShorts.slice(0, 5)) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/videos/${id}/reaction`,
        headers: { cookie },
        payload: { type: 'like' },
      });
    }
  });

  it('höchstens ein Viertel einer Seite kommt aus demselben Kanal', async () => {
    const page = await shortsPage(cookie, { limit: 24 });
    expect(page.items).toHaveLength(24);
    const fromFlood = page.items.filter((v) => floodShorts.includes(v.id)).length;
    // maxPerChannel = ceil(24 / 4)
    expect(fromFlood).toBeLessThanOrEqual(6);
    // … und es ist wirklich gemischt, nicht nur „nicht ganz voll".
    const channels = new Set(page.items.map((v) => v.channel.id));
    expect(channels.size).toBeGreaterThanOrEqual(4);
  });

  it('auch über mehrere Seiten bleibt der Anteil begrenzt', async () => {
    const fresh = await register('flood-viewer2@reco.de', 'FloodViewer2');
    await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/channel',
      headers: { cookie: fresh },
      payload: { channelId: floodChannel },
    });
    let session: string | undefined;
    for (let p = 1; p <= 3; p++) {
      const page = await shortsPage(fresh, { limit: 24, page: p, session });
      session = page.session;
      const fromFlood = page.items.filter((v) => floodShorts.includes(v.id)).length;
      expect(fromFlood).toBeLessThanOrEqual(6);
    }
  });

  it('nie mehr als zwei Shorts desselben Kanals direkt hintereinander', async () => {
    const fresh = await register('flood-viewer3@reco.de', 'FloodViewer3');
    await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions/channel',
      headers: { cookie: fresh },
      payload: { channelId: floodChannel },
    });
    const page = await shortsPage(fresh, { limit: 24 });
    const ids = page.items.map((v) => v.channel.id);
    let run = 1;
    for (let i = 1; i < ids.length; i++) {
      run = ids[i] === ids[i - 1] ? run + 1 : 1;
      expect(run).toBeLessThanOrEqual(2);
    }
  });
});
