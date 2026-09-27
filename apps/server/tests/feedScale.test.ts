// Große Kataloge: Feeds ranken über eine begrenzte Kandidatenmenge
// (services/feedCandidates.ts) und wählen ihren Einstieg nach der Datenlage
// (Abo-Feed: Kanäle oder Feed-Index, „Weitere Videos": Beliebt-Liste). Die
// Test-Instanzen der anderen Dateien sind zu klein, um diese Wege überhaupt zu
// betreten — hier liegen gut 6000 Videos, direkt per SQL angelegt.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let viewer: { cookie: string; id: string };
let quiet: { cookie: string; id: string };
let musikId: string;
const now = Date.now();
const MINUTE = 60_000;

async function register(email: string, name: string): Promise<{ cookie: string; id: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  const cookie = extractSessionCookie(res.headers['set-cookie']);
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
  return { cookie, id: me.json().id as string };
}

async function run(statement: string) {
  const { client } = await import('../src/db/index.js');
  return client.execute(statement);
}

async function ids(statement: string): Promise<string[]> {
  return (await run(statement)).rows.map((row) => String(row.id));
}

/** Was ein Gast im Feed sehen darf (alle angelegten Kanäle sind öffentlich). */
const VISIBLE = `visibility = 'public' AND status = 'ready' AND published_at <= ${now}`;

beforeAll(async () => {
  app = await createTestApp();
  const owner = await register('skala-owner@test.de', 'Skala Besitzer');
  viewer = await register('skala-viewer@test.de', 'Skala Zuschauer');
  quiet = await register('skala-still@test.de', 'Skala Leise');

  // „flut": 5200 neue Videos · r0–r9: je 100 ältere, jedes fünfte ein Short ·
  // „still": 3 uralte Videos ohne Aufrufe. Aufrufe paarweise verschieden
  // (7919 ist teilerfremd zu 100 000), damit „beliebt" eindeutig sortiert.
  await run(`INSERT INTO channels (id, user_id, handle, name, description, created_at)
    SELECT 'ch-' || n, '${owner.id}', 'skala-' || n, 'Kanal ' || n, '', ${now}
    FROM (SELECT 'flut' AS n UNION ALL SELECT 'still' UNION ALL SELECT 'r0' UNION ALL SELECT 'r1'
      UNION ALL SELECT 'r2' UNION ALL SELECT 'r3' UNION ALL SELECT 'r4' UNION ALL SELECT 'r5'
      UNION ALL SELECT 'r6' UNION ALL SELECT 'r7' UNION ALL SELECT 'r8' UNION ALL SELECT 'r9')`);
  await run(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 6202)
    INSERT INTO videos (id, channel_id, title, visibility, status, is_short, duration_seconds,
      published_at, created_at, updated_at, views)
    SELECT 'sv-' || i,
      CASE WHEN i < 5200 THEN 'ch-flut' WHEN i < 6200 THEN 'ch-r' || ((i - 5200) / 100)
        ELSE 'ch-still' END,
      'Video ' || i, 'public', 'ready',
      CASE WHEN i >= 5200 AND i < 6200 AND i % 5 = 0 THEN 1 ELSE 0 END,
      CASE WHEN i >= 5200 AND i < 6200 AND i % 5 = 0 THEN 30 ELSE 300 END,
      CASE WHEN i < 6200 THEN ${now} - (i + 1) * ${MINUTE}
        ELSE ${now} - 400 * 86400000 - (i - 6200) * ${MINUTE} END,
      ${now} - 500 * 86400000, ${now},
      CASE WHEN i < 6200 THEN (i * 7919) % 100000 ELSE 0 END
    FROM n`);
  musikId = String((await run(`SELECT id FROM video_categories WHERE slug = 'musik'`)).rows[0]!.id);
  await run(`UPDATE videos SET category_id = '${musikId}' WHERE channel_id = 'ch-r3'`);
  // Zuschauer folgt der Flut und r0 (dicht), der Leise nur „still" (dünn)
  await run(`INSERT INTO follows (id, user_id, channel_id, created_at) VALUES
    ('sf-1', '${viewer.id}', 'ch-flut', ${now}), ('sf-2', '${viewer.id}', 'ch-r0', ${now}),
    ('sf-3', '${quiet.id}', 'ch-still', ${now})`);
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe('Feeds bei großem Katalog', () => {
  it('Abo-Feed mit vielen abonnierten Videos: die neuesten, lückenlos über Seiten', async () => {
    const expected = await ids(`SELECT id FROM videos
      WHERE channel_id IN ('ch-flut', 'ch-r0') AND is_short = 0 AND ${VISIBLE}
      ORDER BY coalesce(published_at, created_at) DESC LIMIT 48`);
    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?feed=abos',
      headers: { cookie: viewer.cookie },
    });
    const page1 = first.json() as { items: { id: string }[]; nextCursor: number };
    expect(page1.items.map((v) => v.id)).toEqual(expected.slice(0, 24));
    const second = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/feed?feed=abos&cursor=${page1.nextCursor}`,
      headers: { cookie: viewer.cookie },
    });
    expect((second.json() as { items: { id: string }[] }).items.map((v) => v.id)).toEqual(
      expected.slice(24, 48),
    );
  });

  it('Abo-Feed mit wenigen: ein kleiner, alter Kanal liefert alles — Shorts-Reihe leer', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?feed=abos',
      headers: { cookie: quiet.cookie },
    });
    expect((res.json() as { items: { id: string }[] }).items.map((v) => v.id)).toEqual([
      'sv-6200',
      'sv-6201',
      'sv-6202',
    ]);
    const shorts = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?feed=abos&type=short',
      headers: { cookie: quiet.cookie },
    });
    expect(shorts.json().items).toEqual([]);
  });

  it('„Weitere Videos" → Empfehlungen (Gast): die Meistgesehenen ohne das laufende', async () => {
    const top = await ids(`SELECT id FROM videos WHERE is_short = 0 AND ${VISIBLE}
      ORDER BY views DESC LIMIT 13`);
    const current = top[0]!;
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${current}/related?filter=empfehlungen`,
    });
    const items = (res.json() as { items: { id: string; isShort: boolean }[] }).items;
    expect(items.filter((v) => !v.isShort).map((v) => v.id)).toEqual(top.slice(1, 13));
    expect(items.filter((v) => v.isShort).length).toBeGreaterThan(0);
  });

  it('Kandidaten: Profil-Kanal jenseits der neuesten, Kategorie rein, Shorts vollständig', async () => {
    const { feedCandidateIds } = await import('../src/services/feedCandidates.js');
    // Entdeckungs-Fenster ans obere Ende legen — dort liegen ohnehin die neuesten
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    try {
      const stillIds = ['sv-6200', 'sv-6201', 'sv-6202'];
      const without = await feedCandidateIds({ kind: 'video', now, userId: viewer.id });
      expect(without.length).toBeLessThan(1200);
      expect(without.filter((id) => stillIds.includes(id))).toEqual([]);

      await run(`INSERT INTO user_interests (user_id, kind, ref_id, weight, updated_at)
        VALUES ('${viewer.id}', 'channel', 'ch-still', 5000, ${now})`);
      const withInterest = await feedCandidateIds({ kind: 'video', now, userId: viewer.id });
      expect(withInterest).toEqual(expect.arrayContaining(stillIds));

      const inCategory = await feedCandidateIds({
        kind: 'video',
        now,
        userId: viewer.id,
        categoryId: musikId,
      });
      expect(inCategory.sort()).toEqual(
        (
          await ids(`SELECT id FROM videos WHERE category_id = '${musikId}' AND is_short = 0
            AND ${VISIBLE}`)
        ).sort(),
      );

      const shorts = await feedCandidateIds({ kind: 'short', now });
      expect(shorts.sort()).toEqual(
        (await ids(`SELECT id FROM videos WHERE is_short = 1 AND ${VISIBLE}`)).sort(),
      );
    } finally {
      random.mockRestore();
    }
  });
});
