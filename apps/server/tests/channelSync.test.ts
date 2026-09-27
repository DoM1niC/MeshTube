import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let runnerToken: string;

function rh() {
  return { authorization: `Bearer ${runnerToken}` };
}

// Runner claimt den nächsten Job (Kanal-Importe werden vor Video-Jobs geclaimt).
async function claimJob() {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/runner/jobs/claim',
    headers: rh(),
  });
  return res.json().job as {
    id: string;
    type: string;
    maxVideos?: number;
    syncSince?: number | null;
    isSync?: boolean;
    backfillStart?: number | null;
    contentKind?: 'all' | 'videos' | 'shorts';
  } | null;
}

async function completeChannel(jobId: string, videoUrls: string[], name = 'Kanal') {
  return app.inject({
    method: 'POST',
    url: `/api/v1/runner/channel-imports/${jobId}/complete`,
    headers: rh(),
    payload: { name, videoUrls },
  });
}

async function myChannels(): Promise<Array<{ id: string; synced?: boolean }>> {
  return (
    await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie } })
  ).json();
}

async function videoCount(channelId: string): Promise<number> {
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq, sql } = await import('drizzle-orm');
  const row = await db
    .select({ c: sql<number>`count(*)` })
    .from(videos)
    .where(eq(videos.channelId, channelId))
    .get();
  return Number(row?.c ?? 0);
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'syncer@test.de', password: 'passwort123', displayName: 'Syncer' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const runner = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/runners',
    headers: { cookie },
    payload: { name: 'sync-runner' },
  });
  runnerToken = runner.json().token;
});

afterAll(async () => {
  await app.close();
});

describe('Unbegrenztes Import-Limit', () => {
  it('maxVideos=0 wird durchgereicht und reiht alle gelieferten Videos ein (kein 100-Cap)', async () => {
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@Unlimited', maxVideos: 0 },
    });
    expect(start.statusCode).toBe(201);

    const job = await claimJob();
    expect(job?.type).toBe('channel-import');
    expect(job?.maxVideos).toBe(0);
    expect(job?.isSync).toBe(false);

    const complete = await completeChannel(
      job!.id,
      [
        'https://youtube.com/watch?v=1',
        'https://youtube.com/watch?v=2',
        'https://youtube.com/watch?v=3',
      ],
      'Unlimited',
    );
    expect(complete.statusCode).toBe(200);
    expect(complete.json().queued).toBe(3);
  });
});

describe('Kanal-Sync einrichten', () => {
  it('PUT legt Sync an, GET liefert Config, enabled lässt sich togglen', async () => {
    const ch = (await myChannels())[0]!; // Standard-Kanal
    const put = await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${ch.id}/sync`,
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@MyChan', intervalMinutes: 120 },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().source).toBe('ytdlp');
    expect(put.json().enabled).toBe(true);
    expect(put.json().intervalMinutes).toBe(120);

    const mineOn = await myChannels();
    expect(mineOn.find((c) => c.id === ch.id)?.synced).toBe(true);

    // pausieren
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${ch.id}/sync`,
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@MyChan', enabled: false },
    });
    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${ch.id}/sync`,
      headers: { cookie },
    });
    expect(get.json().enabled).toBe(false);
    const mineOff = await myChannels();
    expect(mineOff.find((c) => c.id === ch.id)?.synced).toBe(false); // pausiert → kein Badge
  });
});

describe('Sync-Lauf', () => {
  it('importiert nur NEUE Videos in den bestehenden Kanal (Dedup, kein neuer Kanal)', async () => {
    // Kanal via Import mit Video X anlegen
    await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@DedupChan', maxVideos: 10 },
    });
    const importJob = await claimJob();
    expect(importJob?.type).toBe('channel-import');
    const created = await completeChannel(
      importJob!.id,
      ['https://youtube.com/watch?v=X'],
      'DedupChan',
    );
    const channelId = created.json().channelId as string;
    expect(await videoCount(channelId)).toBe(1);
    const channelsBefore = (await myChannels()).length;

    // Sync einrichten + Lauf anstoßen
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@DedupChan' },
    });
    const run = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie },
    });
    expect(run.json().result).toBe('queued');

    // Runner claimt den Sync-Job (isSync=true) und liefert [X (schon da), Y (neu)]
    const syncJob = await claimJob();
    expect(syncJob?.type).toBe('channel-import');
    expect(syncJob?.isSync).toBe(true);
    const done = await completeChannel(
      syncJob!.id,
      ['https://youtube.com/watch?v=X', 'https://youtube.com/watch?v=Y'],
      'DedupChan',
    );
    expect(done.json().queued).toBe(1); // nur Y
    expect(done.json().channelId).toBe(channelId); // kein neuer Kanal

    expect(await videoCount(channelId)).toBe(2); // X + Y, nicht 3
    expect((await myChannels()).length).toBe(channelsBefore); // kein Kanal dazugekommen

    const sync = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie },
    });
    expect(sync.json().lastVideosQueued).toBe(1);
  });

  it('ein zweiter Lauf bei laufendem Job meldet „busy" statt doppelt einzureihen', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@BusyChan', maxVideos: 5 },
    });
    const importJob = await claimJob();
    const created = await completeChannel(
      importJob!.id,
      ['https://youtube.com/watch?v=b1'],
      'BusyChan',
    );
    const channelId = created.json().channelId as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@BusyChan' },
    });
    const run1 = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie },
    });
    expect(run1.json().result).toBe('queued');
    // Job noch nicht geclaimt/erledigt → zweiter Lauf ist busy
    const run2 = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie },
    });
    expect(run2.json().result).toBe('busy');

    // Aufräumen: den noch wartenden Sync-Job abschließen, sonst claimt ihn ein Folgetest.
    const pending = await claimJob();
    expect(pending?.type).toBe('channel-import');
    await completeChannel(pending!.id, [], 'BusyChan');
  });
});

describe('keepInSync + Startdatum', () => {
  it('keepInSync richtet nach dem Erst-Import automatisch einen Sync ein', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@KeepSync', maxVideos: 5, keepInSync: true },
    });
    const job = await claimJob();
    const created = await completeChannel(job!.id, ['https://youtube.com/watch?v=k1'], 'KeepSync');
    const channelId = created.json().channelId as string;

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json()).not.toBeNull();
    expect(get.json().enabled).toBe(true);
    expect(get.json().sourceUrl).toBe('https://www.youtube.com/@KeepSync');
  });

  it('Inhaltsart lässt sich nachträglich umstellen und läuft in den nächsten Lauf', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'artwahl@test.de', password: 'passwort123', displayName: 'Artwahl' },
    });
    const c2 = extractSessionCookie(reg.headers['set-cookie']);
    const channelId = (
      await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie: c2 } })
    ).json()[0].id as string;

    // Erst alles, später nur noch Shorts — genau der „nachträglich"-Fall.
    const first = await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c2 },
      payload: { url: 'https://www.youtube.com/@ArtWahl' },
    });
    expect(first.json().contentKind).toBe('all');
    const patched = await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c2 },
      payload: { url: 'https://www.youtube.com/@ArtWahl', contentKind: 'shorts' },
    });
    expect(patched.json().contentKind).toBe('shorts');

    await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie: c2 },
    });
    const job = await claimJob();
    expect(job?.isSync).toBe(true);
    expect(job?.contentKind).toBe('shorts');
  });

  it('Startdatum wird als syncSince (Unix-ms) an den Runner durchgereicht', async () => {
    // frischer Nutzer → eigener Standard-Kanal (kein Kanal-Limit-Konflikt)
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'since@test.de', password: 'passwort123', displayName: 'Since' },
    });
    const c2 = extractSessionCookie(reg.headers['set-cookie']);
    const channelId = (
      await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie: c2 } })
    ).json()[0].id as string;
    const since = Date.UTC(2024, 0, 1); // 01.01.2024
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c2 },
      payload: { url: 'https://www.youtube.com/@SinceChan', syncSince: since },
    });
    const run = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie: c2 },
    });
    expect(run.json().result).toBe('queued');

    const job = await claimJob();
    expect(job?.type).toBe('channel-import');
    expect(job?.isSync).toBe(true);
    expect(job?.syncSince).toBe(since);
  });
});

describe('Robustheit (Review-Fixes)', () => {
  it('ein synchronisierter Kanal lässt sich löschen (target_channel_id-FK blockiert nicht)', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'del@test.de', password: 'passwort123', displayName: 'Del' },
    });
    const c2 = extractSessionCookie(reg.headers['set-cookie']);
    const ch = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: c2 },
      payload: { name: 'DelChan' },
    });
    const channelId = ch.json().id as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c2 },
      payload: { url: 'https://www.youtube.com/@DelChan' },
    });
    // erzeugt einen channel_import_jobs-Eintrag mit target_channel_id=channelId
    const run = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie: c2 },
    });
    expect(run.json().result).toBe('queued');

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: c2 },
    });
    expect(del.statusCode).toBe(200); // ohne den Fix: FK-Verletzung
    const mine = (
      await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie: c2 } })
    ).json() as Array<{ id: string }>;
    expect(mine.find((c) => c.id === channelId)).toBeUndefined();
  });

  it('Watchdog reiht einen hängenden yt-dlp Kanal-Import neu ein', async () => {
    const { db } = await import('../src/db/index.js');
    const { channelImportJobs, users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const { uuidv7 } = await import('uuidv7');
    const userId = (await db.select({ id: users.id }).from(users).limit(1).get())!.id;
    const jobId = uuidv7();
    await db.insert(channelImportJobs).values({
      id: jobId,
      userId,
      sourceUrl: 'https://www.youtube.com/@Stuck',
      source: 'ytdlp',
      status: 'processing',
      runnerId: 'ghost-runner', // kein passender runners-Eintrag → verwaist
      claimedAt: Date.now() - 60 * 60 * 1000, // hängt seit 1 h
      createdAt: Date.now(),
    });
    const { requeueStaleChannelImports } = await import('../src/services/channelImports.js');
    const noopLog = {
      warn() {},
      info() {},
      error() {},
      debug() {},
      trace() {},
      fatal() {},
      child() {
        return noopLog;
      },
    };
    await requeueStaleChannelImports(noopLog as never);
    const row = await db
      .select()
      .from(channelImportJobs)
      .where(eq(channelImportJobs.id, jobId))
      .get();
    expect(row!.status).toBe('pending'); // wieder in der Warteschlange
    expect(row!.runnerId).toBeNull();
    // Aufräumen: der requeuete Ghost-Job darf Folgetests nicht in die Quere
    // kommen (claim nimmt den ältesten pending) → direkt abschließen.
    await db
      .update(channelImportJobs)
      .set({ status: 'done', finishedAt: Date.now() })
      .where(eq(channelImportJobs.id, jobId));
  });
});

describe('Sync-Backfill (>5000 Videos)', () => {
  it('unbegrenzter Sync claimt mit backfillStart und schließt den Backlog bei kurzer Liste ab', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'backfill@test.de', password: 'passwort123', displayName: 'Backfill' },
    });
    const c = extractSessionCookie(reg.headers['set-cookie']);
    const channelId = (
      await app.inject({ method: 'GET', url: '/api/v1/channels/mine', headers: { cookie: c } })
    ).json()[0].id as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c },
      payload: { url: 'https://www.youtube.com/@BackfillChan', maxVideos: 0 },
    });
    const run = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${channelId}/sync/run`,
      headers: { cookie: c },
    });
    expect(run.json().result).toBe('queued');

    const job = await claimJob();
    expect(job?.type).toBe('channel-import');
    expect(job?.backfillStart).toBe(1); // Cursor 0 → ab Position 1 listen

    // kurze Liste (< HARD_CAP) → Backlog gilt als vollständig erfasst
    await completeChannel(job!.id, ['https://youtube.com/watch?v=bf1'], 'BackfillChan');
    const sync = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelId}/sync`,
      headers: { cookie: c },
    });
    expect(sync.statusCode).toBe(200);
    const { db } = await import('../src/db/index.js');
    const { channelSyncs } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const row = await db
      .select()
      .from(channelSyncs)
      .where(eq(channelSyncs.channelId, channelId))
      .get();
    expect(row!.backfillCursor).toBe(-1);
  });

  it('markBackfillProgress rückt den Cursor bei voller Liste weiter', async () => {
    const { markBackfillProgress } = await import('../src/services/channelSync.js');
    const { db } = await import('../src/db/index.js');
    const { channelSyncs, channels, users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const { uuidv7 } = await import('uuidv7');
    const user = await db.select().from(users).limit(1).get();
    const chId = uuidv7();
    await db.insert(channels).values({
      id: chId,
      userId: user!.id,
      handle: 'backfill-cursor-' + chId.slice(-6),
      name: 'CursorTest',
      isDefault: false,
      createdAt: Date.now(),
    });
    await db.insert(channelSyncs).values({
      channelId: chId,
      sourceUrl: 'https://example.org/@x',
      source: 'ytdlp',
      enabled: true,
      intervalMinutes: 720,
      maxVideos: 0,
      backfillCursor: 0,
      createdAt: Date.now(),
    });
    // voller Lauf (listedCount === cap) ab Position 1 → Cursor = 5000
    await markBackfillProgress(chId, 1, 5000, 5000);
    let row = await db.select().from(channelSyncs).where(eq(channelSyncs.channelId, chId)).get();
    expect(row!.backfillCursor).toBe(5000);
    // nächster Lauf ab 5001, nur noch 1200 geliefert → fertig (-1)
    await markBackfillProgress(chId, 5001, 1200, 5000);
    row = await db.select().from(channelSyncs).where(eq(channelSyncs.channelId, chId)).get();
    expect(row!.backfillCursor).toBe(-1);
  });
});
