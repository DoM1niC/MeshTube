import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Pull-to-Refresh auf der Startseite. Jedes Neuladen ist ein Aufruf von Seite 1
// OHNE Sitzungs-ID — genau wie Einstieg und F5. Früher fiel jeder dieser Aufrufe
// auf die Zeitfenster-Sitzung zurück; nach einer Rotation (Pass 3) lieferte das
// nächste Neuladen dann exakt die Seite davor noch einmal. Auf dem Handy brachte
// so nur jedes zweite Ziehen etwas Neues — es sah aus, als ginge es nicht mehr.
//
// Eigene Datei = eigene Datenbank: Der Bestand muss klein und genau bekannt
// sein, sonst rotiert die Sitzung im Test nie.

let app: FastifyInstance;
let viewer: string;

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
  isShort: boolean,
  publishedAt: number,
): Promise<void> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      visibility: 'public',
      publishedAt,
      durationSeconds: isShort ? 30 : 120,
      isShort,
    })
    .where(eq(videos.id, draft.json().id as string));
}

/** Seite 1 ohne Sitzung — so lädt die Startseite (Einstieg, F5, Pull-to-Refresh). */
async function reload(query: string): Promise<{ ids: string[]; session: string }> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/videos/feed?${query}`,
    headers: { cookie: viewer },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { items: { id: string }[]; session: string };
  return { ids: body.items.map((v) => v.id), session: body.session };
}

beforeAll(async () => {
  app = await createTestApp();
  const creators: { cookie: string; channel: string }[] = [];
  for (const name of ['RefreshA', 'RefreshB']) {
    const cookie = await register(`${name.toLowerCase()}@refresh.de`, name);
    creators.push({ cookie, channel: await myChannel(cookie) });
  }
  viewer = await register('viewer@refresh.de', 'Viewer');
  const t = Date.now();
  // 10 Videos und 7 Shorts auf zwei Kanäle verteilt
  for (let i = 0; i < 10; i++) {
    const c = creators[i % 2]!;
    await makeVideo(c.cookie, c.channel, `Video ${i}`, false, t - i * 1000);
  }
  for (let i = 0; i < 7; i++) {
    const c = creators[i % 2]!;
    await makeVideo(c.cookie, c.channel, `Short ${i}`, true, t - i * 1000);
  }
});

afterAll(async () => {
  await app.close();
});

describe('Pull-to-Refresh: jedes Neuladen der Startseite bringt Neues', () => {
  it('Grid und Shorts-Reihe wiederholen nie die Seite davor — auch nach der Rotation', async () => {
    let prevVideos: string[] = [];
    let prevShorts: string[] = [];
    const videoSessions = new Set<string>();
    const shortSessions = new Set<string>();
    for (let round = 0; round < 8; round++) {
      // Wie die Startseite: Grid und Shorts-Reihe laden gemeinsam. Seiten à 4
      // bzw. 3 — nach zwei Runden ist die jeweilige Sitzung erschöpft.
      const videos = await reload('type=video&feed=fuer-dich&limit=4');
      const shorts = await reload('type=short&limit=3');
      videoSessions.add(videos.session);
      shortSessions.add(shorts.session);

      // Mindestens der Rest, der bei einer Rotation übrig bleibt
      // (10 − 2·4 = 2 bzw. 7 − 2·3 = 1). Vor dem Fix: 0, jede zweite Runde.
      const newVideos = videos.ids.filter((id) => !prevVideos.includes(id));
      const newShorts = shorts.ids.filter((id) => !prevShorts.includes(id));
      expect(newVideos.length).toBeGreaterThanOrEqual(2);
      expect(newShorts.length).toBeGreaterThanOrEqual(1);
      // … und zwar OBEN — auf dem Handy sieht man nur die ersten Karten.
      expect(prevVideos).not.toContain(videos.ids[0]);
      expect(prevShorts).not.toContain(shorts.ids[0]);

      prevVideos = videos.ids;
      prevShorts = shorts.ids;
    }
    // Beide Sitzungen haben wirklich rotiert — sonst hätte der Test den
    // Fehlerfall gar nicht erreicht.
    expect(videoSessions.size).toBeGreaterThan(1);
    expect(shortSessions.size).toBeGreaterThan(1);
  });
});

describe('Der Swipe-Feed stempelt die Shorts-Reihe nicht zurück', () => {
  // `feed_impressions` hat EINE Zeile je (Nutzer, Item). Liefert der Swipe-Feed
  // einen Short aus, den die Startseiten-Reihe gerade gezeigt hat, überschreibt
  // er dessen Sitzung — für die Startseite galt der Short danach als „noch nicht
  // gezeigt" und kam beim nächsten Neuladen wieder. Ausgelöst wurde das
  // massenhaft vom Preloading: Jeder Touch auf eine Short-Karte (auch beim
  // Pull-to-Refresh) lud die Daten des Swipe-Feeds vor = 24 Shorts ausgeliefert.
  let cookie: string;

  beforeAll(async () => {
    const creators: { cookie: string; channel: string }[] = [];
    for (const name of ['CrossA', 'CrossB', 'CrossC']) {
      const c = await register(`${name.toLowerCase()}@refresh.de`, name);
      creators.push({ cookie: c, channel: await myChannel(c) });
    }
    cookie = await register('cross-viewer@refresh.de', 'CrossViewer');
    // Genug Shorts, dass weder Reihe noch Swipe-Feed ihre Sitzung erschöpfen
    // (3 × 12 + 2 × 24 = 84 ausgeliefert) — eine Wiederholung kann hier NUR vom
    // Überstempeln kommen.
    const t = Date.now();
    for (let i = 0; i < 120; i++) {
      const c = creators[i % 3]!;
      await makeVideo(c.cookie, c.channel, `Cross Short ${i}`, true, t - i * 1000);
    }
  });

  async function row(): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&limit=12',
      headers: { cookie },
    });
    return (res.json() as { items: { id: string }[] }).items.map((v) => v.id);
  }

  async function swipeEntry(): Promise<void> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&limit=24&browse=1',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
  }

  it('nach einem Swipe-Aufruf zeigt das Neuladen andere Shorts', async () => {
    const first = await row();
    await swipeEntry();
    const second = await row();
    await swipeEntry();
    const third = await row();
    expect(second.filter((id) => first.includes(id))).toEqual([]);
    expect(third.filter((id) => first.includes(id) || second.includes(id))).toEqual([]);
  });
});
