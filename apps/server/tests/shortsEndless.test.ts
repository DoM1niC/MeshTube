import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Ein Swipe-Feed hat kein Ende. Selbst wenn alle Shorts einer Instanz schon
// gezeigt wurden, muss es weitergehen — notfalls mit Wiederholungen, am
// längsten nicht Gesehenes zuerst.
//
// Diese Datei bekommt eine EIGENE Wegwerf-Datenbank (createTestApp) und legt
// bewusst weniger Shorts an, als auf eine Seite passen. Genau dort ging der
// Feed vorher zu Ende: Die nächste Seite hing an `items.length >= limit`, eine
// knappe Seite beendete ihn also endgültig. Auf einer gut gefüllten Instanz
// (wie in feedRecommendations.test.ts) fällt das nie auf.

let app: FastifyInstance;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannel(cookie: string): Promise<{ id: string; handle: string }> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  const row = res.json()[0] as { id: string; handle: string };
  return { id: row.id, handle: row.handle };
}

async function makeShort(cookie: string, channelId: string, title: string): Promise<string> {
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
      publishedAt: Date.now(),
      durationSeconds: 30,
      isShort: true,
    })
    .where(eq(videos.id, id));
  return id;
}

type FeedPage = { items: { id: string }[]; nextCursor: number | null; session?: string };

async function shortsPage(
  cookie: string | null,
  opts: { limit?: number; page?: number; session?: string; channel?: string } = {},
): Promise<FeedPage> {
  const query = new URLSearchParams({
    type: 'short',
    browse: '1',
    limit: String(opts.limit ?? 24),
  });
  if (opts.page) query.set('page', String(opts.page));
  if (opts.session) query.set('session', opts.session);
  if (opts.channel) query.set('channel', opts.channel);
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/videos/feed?${query.toString()}`,
    headers: cookie ? { cookie } : {},
  });
  expect(res.statusCode).toBe(200);
  return res.json() as FeedPage;
}

let creator: string;
let channel: { id: string; handle: string };
const alle: string[] = [];
const kanalShorts: string[] = [];

beforeAll(async () => {
  app = await createTestApp();
  creator = await register('small-creator@endless.de', 'SmallCreator');
  channel = await myChannel(creator);
  // Fünf Shorts — deutlich weniger als eine Seite (24).
  for (let i = 0; i < 5; i++) {
    const id = await makeShort(creator, channel.id, `Klein ${i}`);
    kanalShorts.push(id);
    alle.push(id);
  }
  // Zweiter Kanal, damit „nur dieser Kanal" überhaupt messbar ist.
  const zweiter = await register('small-creator2@endless.de', 'SmallCreator2');
  const zweiterKanal = await myChannel(zweiter);
  for (let i = 0; i < 6; i++) {
    alle.push(await makeShort(zweiter, zweiterKanal.id, `Zweiter ${i}`));
  }
});

afterAll(async () => {
  await app.close();
});

describe('Kleine Instanz: der Shorts-Feed endet trotzdem nie', () => {
  it('eine nicht volle Seite hat trotzdem eine Fortsetzung', async () => {
    const cookie = await register('small-viewer@endless.de', 'SmallViewer');
    const page = await shortsPage(cookie, { limit: 24 });
    expect(page.items).toHaveLength(alle.length); // 11 < 24 ⇒ Seite bleibt knapp
    // Der Kern der Regression: Vorher war hier Schluss, obwohl der Nutzer noch
    // gar nichts gesehen hatte.
    expect(page.nextCursor).not.toBeNull();
  });

  it('zehn Seiten am Stück liefern immer noch Shorts', async () => {
    const cookie = await register('small-viewer2@endless.de', 'SmallViewer2');
    let session: string | undefined;
    for (let p = 1; p <= 10; p++) {
      const page = await shortsPage(cookie, { limit: 24, page: p, session });
      session = page.session;
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.nextCursor).not.toBeNull();
    }
  });

  it('kein Short wird übersprungen — alle fünf kommen vor', async () => {
    const cookie = await register('small-viewer3@endless.de', 'SmallViewer3');
    const gesehen = new Set<string>();
    let session: string | undefined;
    for (let p = 1; p <= 3; p++) {
      const page = await shortsPage(cookie, { limit: 24, page: p, session });
      session = page.session;
      for (const v of page.items) gesehen.add(v.id);
    }
    expect([...gesehen].sort()).toEqual([...alle].sort());
  });

  it('nach der Rotation kippt der Feed nicht in einen einzigen Kanal', async () => {
    // Pass 3 rotiert hier schon nach wenigen Seiten (die Instanz ist kleiner als
    // eine Seite). Mit frischer Sitzungs-ID war die Sitzungs-Sperre wertlos —
    // der Kanal-Vorrang zog dieselben fünf Shorts bei JEDEM Nachladen wieder
    // nach vorn, und man bekam praktisch nur noch diesen einen Kanal.
    const cookie = await register('small-scope2@endless.de', 'SmallScope2');
    let session: string | undefined;
    let ausKanal = 0;
    let gesamt = 0;
    for (let p = 1; p <= 9; p++) {
      const page = await shortsPage(cookie, {
        limit: 3,
        page: p,
        session,
        channel: channel.handle,
      });
      session = page.session;
      // Die ersten Seiten gehören dem Kanal — das ist der Sinn des Einstiegs.
      if (p < 4) continue;
      for (const v of page.items) {
        gesamt++;
        if (kanalShorts.includes(v.id)) ausKanal++;
      }
    }
    expect(gesamt).toBeGreaterThan(0);
    // Bestand 5 : 6 → alles jenseits von zwei Dritteln ist Monokultur.
    expect(ausKanal).toBeLessThanOrEqual(Math.ceil(gesamt * 0.67));
  });

  it('auch Gäste laufen nicht ins Leere', async () => {
    for (let p = 1; p <= 5; p++) {
      const page = await shortsPage(null, { limit: 24, page: p });
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.nextCursor).not.toBeNull();
    }
  });

  it('der Kanal-Vorrang wiederholt sich nicht, sobald die Sitzung rotiert', async () => {
    // Pass 3 rotiert auf dieser Instanz sofort (alles war nach Seite 1 dran).
    // Mit frischer Sitzungs-ID war die Sitzungs-Sperre wertlos und der
    // Kanal-Vorrang zog dieselben Shorts bei JEDEM Nachladen wieder nach vorn —
    // der Client verwarf sie als Dubletten und der Feed stand still.
    const cookie = await register('small-scope@endless.de', 'SmallScope');
    const p1 = await shortsPage(cookie, { limit: 3, channel: channel.handle });
    const ersteSeite = p1.items.map((v) => v.id);
    expect(ersteSeite).toHaveLength(3);
    const p2 = await shortsPage(cookie, {
      limit: 3,
      page: 2,
      session: p1.session,
      channel: channel.handle,
    });
    for (const id of p2.items.map((v) => v.id)) expect(ersteSeite).not.toContain(id);
  });
});

describe('Die Startseite endet, statt sich zu wiederholen', () => {
  // Gegenstück zum Swipe-Feed: „Für dich" ist eine Grid-Liste. Sie kann dasselbe
  // Video nicht zweimal zeigen — der Client filtert Wiederholungen weg, die
  // Liste wächst nicht, der Sentinel bleibt im Bild und der
  // IntersectionObserver feuert sofort erneut. Genau das war die Endlosschleife
  // mit flackernden Skeleton-Karten. Also: keine Sitzungsrotation auf der
  // Startseite, sondern ein sauberes Ende.
  async function homePage(
    cookie: string,
    opts: { page?: number; session?: string } = {},
  ): Promise<FeedPage> {
    const query = new URLSearchParams({ type: 'video', feed: 'fuer-dich', limit: '4' });
    if (opts.page) query.set('page', String(opts.page));
    if (opts.session) query.set('session', opts.session);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/feed?${query.toString()}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as FeedPage;
  }

  beforeAll(async () => {
    // Sechs normale Videos (keine Shorts) — weniger als zwei volle Seiten.
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    for (let i = 0; i < 6; i++) {
      const id = await makeShort(creator, channel.id, `Langvideo ${i}`);
      await db
        .update(videos)
        .set({ isShort: false, durationSeconds: 300 })
        .where(eq(videos.id, id));
    }
  });

  it('liefert jedes Video genau einmal und hört dann auf', async () => {
    const cookie = await register('home-end@endless.de', 'HomeEnd');
    const gesehen: string[] = [];
    let session: string | undefined;
    let cursor: number | null = 1;
    let runden = 0;
    while (cursor !== null && runden < 20) {
      const page: FeedPage = await homePage(cookie, { page: cursor, session });
      session = page.session;
      cursor = page.nextCursor;
      gesehen.push(...page.items.map((v) => v.id));
      runden++;
    }
    // Kein Endlosblättern …
    expect(cursor).toBeNull();
    expect(runden).toBeLessThan(20);
    // … und keine Wiederholung, die der Client ohnehin wegwerfen müsste.
    expect(new Set(gesehen).size).toBe(gesehen.length);
    expect(gesehen).toHaveLength(6);
  });
});
