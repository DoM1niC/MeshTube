// Suche bei vielen Treffern und die Pflege des Volltext-Index (services/search.ts):
// Filter wirken vor dem Schnitt, die föderierte Suche findet Wörter in beliebiger
// Reihenfolge, der Index bleibt ohne Dubletten und Waisen, und der Abgleich beim
// Start wächst linear statt quadratisch mit dem Katalog.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let userId: string;
let channelId: string;
const now = Date.now();

async function run(statement: string) {
  const { client } = await import('../src/db/index.js');
  return client.execute(statement);
}

async function count(statement: string): Promise<number> {
  return Number((await run(statement)).rows[0]!.n);
}

/** Zeilen im Index bzw. in der Zuordnung für ein Video. */
async function indexRows(videoId: string): Promise<{ fts: number; mapped: number }> {
  return {
    fts: await count(`SELECT count(*) AS n FROM videos_fts WHERE video_id = '${videoId}'`),
    mapped: await count(
      `SELECT count(*) AS n FROM video_search_rows WHERE video_id = '${videoId}'`,
    ),
  };
}

/** Öffentliche, fertige Videos direkt per SQL; `i` läuft von 0 bis count-1. */
async function seed(opts: {
  prefix: string;
  count: number;
  title: string;
  description?: string;
  isShort?: boolean;
  channel?: string;
}): Promise<void> {
  await run(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${opts.count - 1})
    INSERT INTO videos (id, channel_id, title, description, visibility, status, is_short,
      duration_seconds, published_at, created_at, updated_at, views)
    SELECT '${opts.prefix}' || i, '${opts.channel ?? channelId}', ${opts.title},
      ${opts.description ?? "''"}, 'public', 'ready', ${opts.isShort ? 1 : 0},
      ${opts.isShort ? 30 : 300}, ${now} - 60000 - i * 1000, ${now} - 60000 - i * 1000, ${now},
      i * 7 FROM n`);
}

async function search(query: string) {
  const res = await app.inject({ method: 'GET', url: `/api/v1/search?${query}` });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: { id: string; isShort: boolean; views: number; publishedAt: number }[];
    remoteItems: { id: string }[];
  };
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'suchindex@test.de', password: 'passwort123', displayName: 'Suchindex' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  userId = (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } })).json()
    .id as string;
  channelId = (
    await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie } })
  ).json()[0].id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Suche bei vielen Treffern', () => {
  it('Filter greifen vor dem Schnitt: auch schwach passende Shorts werden gefunden', async () => {
    // 120 Videos mit dem Wort dreimal im kurzen Titel (hohe Relevanz), 5 Shorts
    // mit ihm nur einmal in einer langen Beschreibung. Vorher kamen die besten
    // 100 Treffer aus dem Index und erst danach der Filter — keine Shorts.
    await seed({
      prefix: 'fp-',
      count: 120,
      title: "'Fensterputz Fensterputz Fensterputz ' || i",
    });
    await seed({
      prefix: 'fs-',
      count: 5,
      isShort: true,
      title: "'Clip ' || i",
      description: `'${'Ein langer Text über Leitern, Eimer und Wetter. '.repeat(8)}Fensterputz nebenbei.'`,
    });
    const { backfillSearchIndex } = await import('../src/services/search.js');
    expect(await backfillSearchIndex()).toBe(125);

    const shorts = await search('q=fensterputz&type=short');
    expect(shorts.items.map((v) => v.id).sort()).toEqual(['fs-0', 'fs-1', 'fs-2', 'fs-3', 'fs-4']);

    const relevant = await search('q=fensterputz');
    expect(relevant.items).toHaveLength(24);
    expect(relevant.items.every((v) => !v.isShort)).toBe(true);

    const newest = await search('q=fensterputz&sort=newest');
    const published = newest.items.map((v) => v.publishedAt);
    expect(published).toEqual([...published].sort((a, b) => b - a));
    expect(published[0]).toBe(now - 60000);

    const popular = await search('q=fensterputz&sort=popular');
    const views = popular.items.map((v) => v.views);
    expect(views).toEqual([...views].sort((a, b) => b - a));
    expect(views[0]).toBe(119 * 7);
  });

  it('föderierte Suche: jedes Wort muss vorkommen, die Reihenfolge ist egal', async () => {
    await run(`INSERT INTO remote_actors (id, uri, handle, domain, inbox_url, created_at)
      VALUES ('ra-such', 'https://peer.example/a/such', 'such', 'peer.example',
        'https://peer.example/inbox', ${now})`);
    await run(`INSERT INTO remote_videos (id, remote_actor_id, uri, title, description, published_at, created_at)
      VALUES ('rv-such', 'ra-such', 'https://peer.example/v/such', 'Alpha Beta Gamma Konzert',
        'Mitschnitt vom Sommerfest', ${now}, ${now})`);
    expect((await search('q=konzert+alpha')).remoteItems.map((v) => v.id)).toContain('rv-such');
    expect((await search('q=sommerfest+gamma')).remoteItems.map((v) => v.id)).toContain('rv-such');
    expect((await search('q=konzert+omega')).remoteItems.map((v) => v.id)).not.toContain('rv-such');
  });
});

describe('Pflege des Volltext-Index', () => {
  it('neu indexieren ersetzt die Zeile — auch bei gleichzeitigen Aufrufen', async () => {
    const { reindexVideo } = await import('../src/services/search.js');
    await reindexVideo('fp-7');
    await reindexVideo('fp-7');
    await Promise.all([reindexVideo('fp-7'), reindexVideo('fp-7'), reindexVideo('fp-7')]);
    expect(await indexRows('fp-7')).toEqual({ fts: 1, mapped: 1 });
  });

  it('gelöschtes Video verschwindet aus dem Index, auch nach dem Löschen der Zeile', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/videos/fp-8',
      headers: { cookie },
    });
    expect(res.statusCode).toBeLessThan(300);
    expect(await indexRows('fp-8')).toEqual({ fts: 0, mapped: 0 });
  });

  it('Kaskaden: Einträge der Videos eines gelöschten Kanals räumt das Aufräumen weg', async () => {
    await run(`INSERT INTO channels (id, user_id, handle, name, description, created_at)
      VALUES ('ch-weg', '${userId}', 'kanal-weg', 'Kanal weg', '', ${now})`);
    await seed({ prefix: 'kw-', count: 3, title: "'Kanalweg ' || i", channel: 'ch-weg' });
    const { backfillSearchIndex, pruneSearchIndex } = await import('../src/services/search.js');
    expect(await backfillSearchIndex()).toBe(3);
    expect(await indexRows('kw-1')).toEqual({ fts: 1, mapped: 1 });

    await run(`DELETE FROM channels WHERE id = 'ch-weg'`);
    expect(await count(`SELECT count(*) AS n FROM videos WHERE id LIKE 'kw-%'`)).toBe(0);
    expect(await pruneSearchIndex()).toBe(3);
    for (const id of ['kw-0', 'kw-1', 'kw-2']) {
      expect(await indexRows(id)).toEqual({ fts: 0, mapped: 0 });
    }
  });

  it('Abgleich beim Start: fehlende nachtragen, Zeilen ohne Zuordnung entfernen', async () => {
    // fehlend: Zeile und Zuordnung weg
    const row = (await run(`SELECT fts_rowid FROM video_search_rows WHERE video_id = 'fp-9'`))
      .rows[0]!;
    await run(`DELETE FROM videos_fts WHERE rowid = ${Number(row.fts_rowid)}`);
    await run(`DELETE FROM video_search_rows WHERE video_id = 'fp-9'`);
    // Altlast: eine zweite Zeile ohne Zuordnung (wie vor Migration 0082 möglich)
    await run(`INSERT INTO videos_fts (video_id, title, description, tags, channel_name)
      VALUES ('fp-10', 'Altlast Dublette', '', '', '')`);
    expect((await indexRows('fp-10')).fts).toBe(2);

    const { backfillSearchIndex } = await import('../src/services/search.js');
    expect(await backfillSearchIndex()).toBe(1);
    expect(await indexRows('fp-9')).toEqual({ fts: 1, mapped: 1 });
    expect(await indexRows('fp-10')).toEqual({ fts: 1, mapped: 1 });
    expect((await search('q=altlast')).items).toEqual([]);
  });

  it('Abgleich wächst linear: 5000 indexierte Videos in unter einer Sekunde', async () => {
    // Vorher prüfte ein LEFT JOIN auf die nicht indizierte video_id den ganzen
    // Index je Video — hier rund 5 s, bei 20 000 Videos 83 s vor dem Serverstart
    await seed({ prefix: 'bulk-', count: 5000, title: "'Massenvideo ' || i" });
    const { backfillSearchIndex } = await import('../src/services/search.js');
    expect(await backfillSearchIndex()).toBe(5000);
    const started = performance.now();
    expect(await backfillSearchIndex()).toBe(0);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
