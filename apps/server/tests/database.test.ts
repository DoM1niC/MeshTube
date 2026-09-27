import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

// SQLite-Anbindung (src/db/index.ts): WAL + synchronous=NORMAL auf jeder
// Pool-Verbindung, Transaktions-Sperre im Prozess, Indizes der heißen Abfragen.

let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

describe('SQLite-Anbindung', () => {
  it('läuft im WAL-Modus, jede Pool-Verbindung mit synchronous=NORMAL', async () => {
    const { client } = await import('../src/db/index.js');
    const mode = await client.execute('PRAGMA journal_mode');
    expect(mode.rows[0]?.journal_mode).toBe('wal');
    // Parallel angefordert = jede Verbindung des Pools (8) einmal
    const rows = await Promise.all(
      Array.from({ length: 8 }, () => client.execute('PRAGMA synchronous')),
    );
    expect(rows.map((r) => Number(r.rows[0]?.synchronous))).toEqual(Array(8).fill(1));
  });

  it('ein Schreibzugriff wartet auf eine offene Transaktion statt mit SQLITE_BUSY zu scheitern', async () => {
    const { db } = await import('../src/db/index.js');
    const { tags } = await import('../src/db/schema.js');
    const { inArray } = await import('drizzle-orm');

    // „Andere Anfrage": außerhalb der Transaktion geplant, schreibt, während
    // die Transaktion an einem echten Wartepunkt (Makrotask) hängt
    let concurrent: Promise<unknown> | undefined;
    const scheduled = new Promise<void>((resolve) =>
      setTimeout(() => {
        concurrent = db.insert(tags).values({ id: 'db-test-parallel', name: 'parallel' }).run();
        resolve();
      }, 10),
    );

    await db.transaction(async (tx) => {
      await tx.insert(tags).values({ id: 'db-test-tx-1', name: 'transaktion-1' });
      await new Promise((resolve) => setTimeout(resolve, 60));
      // Lesen über das globale db AUS der Transaktion heraus blockiert sich nicht selbst
      await db.select().from(tags).limit(1).all();
      await tx.insert(tags).values({ id: 'db-test-tx-2', name: 'transaktion-2' });
    });
    await scheduled;
    await expect(concurrent).resolves.toBeDefined();

    const names = (
      await db
        .select({ name: tags.name })
        .from(tags)
        .where(inArray(tags.id, ['db-test-tx-1', 'db-test-tx-2', 'db-test-parallel']))
        .all()
    ).map((t) => t.name);
    expect(names.sort()).toEqual(['parallel', 'transaktion-1', 'transaktion-2']);
  });

  it('die heißen Abfragen laufen über Indizes statt über ganze Tabellen', async () => {
    const { client } = await import('../src/db/index.js');
    const plan = async (sql: string) =>
      (await client.execute(`EXPLAIN QUERY PLAN ${sql}`)).rows
        .map((r) => String(r.detail))
        .join(' | ');

    expect(
      await plan(
        "SELECT * FROM comments WHERE video_id = 'v' AND parent_id IS NULL ORDER BY created_at DESC LIMIT 20",
      ),
    ).toContain('comments_video_parent_created_idx');
    expect(await plan("SELECT * FROM comments WHERE parent_id IN ('a', 'b')")).toContain(
      'comments_parent_created_idx',
    );
    expect(await plan("SELECT video_id FROM video_tags WHERE tag_id = 't'")).toContain(
      'video_tags_tag_idx',
    );
    expect(
      await plan(
        "SELECT * FROM remote_videos WHERE remote_actor_id = 'a' ORDER BY published_at DESC LIMIT 24",
      ),
    ).toContain('remote_videos_actor_published_idx');
    expect(
      await plan(
        "SELECT * FROM transcode_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1",
      ),
    ).toContain('transcode_jobs_status_created_idx');
  });

  it('jeder Fremdschlüssel ist die führende Spalte eines Index', async () => {
    // SQLite legt für Fremdschlüssel KEINEN Index an. Ohne ihn liest jede
    // Kaskade (ein gelöschtes Video → watch_history) und jede Suche nach der
    // Spalte die ganze Tabelle — bei 1 Mio. Verlaufszeilen 36 ms je Video statt
    // 0,3 ms, und libsql hält währenddessen den ganzen Server an.
    const { client } = await import('../src/db/index.js');
    const rows = async (sql: string) => (await client.execute(sql)).rows;
    const tables = await rows(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%' AND name NOT LIKE '__drizzle%'",
    );
    const missing: string[] = [];
    for (const { name: table } of tables) {
      const leading = new Set<string>();
      for (const index of await rows(`PRAGMA index_list("${table}")`)) {
        const first = (await rows(`PRAGMA index_info("${index.name}")`)).find(
          (c) => Number(c.seqno) === 0,
        );
        if (first) leading.add(String(first.name));
      }
      for (const fk of await rows(`PRAGMA foreign_key_list("${table}")`)) {
        if (Number(fk.seq) === 0 && !leading.has(String(fk.from))) {
          missing.push(`${table}.${fk.from} → ${fk.table}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
