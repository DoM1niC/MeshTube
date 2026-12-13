import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let adminCookie: string;
let runnerToken: string;
let secondRunnerToken: string;
let channelId: string;

async function createQueuedVideo(title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: adminCookie },
    payload: { channelId, filename: `${title}.mp4` },
  });
  const id = draft.json().id as string;
  const { markUploadComplete } = await import('../src/services/videos.js');
  const { createTranscodeJob } = await import('../src/services/transcodeJobs.js');
  await markUploadComplete(id, `videos/${id}/original.mp4`);
  await createTranscodeJob(id);
  return id;
}

function runnerHeaders(token: string) {
  return { authorization: `Bearer ${token}` };
}

beforeAll(async () => {
  app = await createTestApp();
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: adminCookie },
  });
  channelId = mine.json()[0].id;

  for (const name of ['runner-eins', 'runner-zwei']) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/runners',
      headers: { cookie: adminCookie },
      payload: { name },
    });
    if (name === 'runner-eins') runnerToken = res.json().token;
    else secondRunnerToken = res.json().token;
  }
});

afterAll(async () => {
  await app.close();
});

describe('Runner-Verwaltung', () => {
  it('erzeugt Runner mit einmalig sichtbarem Token', async () => {
    expect(runnerToken).toMatch(/^mtr_/);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/runners',
      headers: { cookie: adminCookie },
    });
    expect(list.json().map((r: { name: string }) => r.name)).toContain('runner-eins');
    // Token taucht in der Liste nicht auf
    expect(JSON.stringify(list.json())).not.toContain(runnerToken);
  });

  it('lehnt ungültige Tokens ab (401)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/heartbeat',
      headers: runnerHeaders('mtr_falscher-token'),
    });
    expect(res.statusCode).toBe(401);
  });

  it('Heartbeat funktioniert mit gültigem Token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/heartbeat',
      headers: runnerHeaders(runnerToken),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().name).toBe('runner-eins');
  });
});

describe('Job-Verarbeitung', () => {
  it('claimt Jobs atomar — zwei Runner bekommen nie denselben Job', async () => {
    const videoId = await createQueuedVideo('claim-test');

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(first.json().job.videoId).toBe(videoId);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(secondRunnerToken),
    });
    expect(second.json().job).toBeNull();

    // Video steht jetzt auf processing
    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(video.json().status).toBe('processing');

    // Fortschritt melden — erscheint in der Studio-Liste
    const jobId = first.json().job.id;
    await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${jobId}/progress`,
      headers: runnerHeaders(runnerToken),
      payload: { progress: 42 },
    });
    const studio = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/mine',
      headers: { cookie: adminCookie },
    });
    const entry = studio.json().items.find((v: { id: string }) => v.id === videoId);
    expect(entry.processingProgress).toBe(42);
    // … und im Einzelabruf — davon lebt die offene Watch-Seite des Inhabers
    const single = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(single.json().processingProgress).toBe(42);

    // Abschließen → Video ready mit HLS-Pfad, Dauer, publishedAt
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${jobId}/complete`,
      headers: runnerHeaders(runnerToken),
      payload: { durationSeconds: 42.5, isShort: false },
    });
    expect(complete.statusCode).toBe(200);

    const ready = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(ready.json().status).toBe('ready');
    expect(ready.json().processingProgress).toBeUndefined();
    expect(ready.json().durationSeconds).toBe(43);
    // Der Entwurf ist visibility=private ⇒ geschützt ⇒ die URL kommt für den
    // angemeldeten Inhaber MIT Medien-Token; nur öffentliche bleiben unsigniert.
    expect(ready.json().hlsUrl).toMatch(
      new RegExp(`^/media/videos/${videoId}/hls/master\\.m3u8\\?t=1\\.[^.]+\\.m\\.`),
    );
    expect(ready.json().publishedAt).not.toBeNull();
  });

  it('ein fertig gewordenes Video ist für Gäste sofort abrufbar (kein 60-s-Nachlauf)', async () => {
    const videoId = await createQueuedVideo('sofort-sichtbar');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const path = await import('node:path');
    await db.update(videos).set({ visibility: 'public' }).where(eq(videos.id, videoId));
    const file = path.join(process.env.MEDIA_DIR!, `videos/${videoId}/hls/master.m3u8`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '#EXTM3U\n');
    const guest = () =>
      app.inject({ method: 'GET', url: `/media/videos/${videoId}/hls/master.m3u8` });

    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(claim.json().job.videoId).toBe(videoId);
    // In Verarbeitung: nein — und das merkt sich der Medien-Wächter 60 s
    expect((await guest()).statusCode).toBe(404);

    await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${claim.json().job.id}/complete`,
      headers: runnerHeaders(runnerToken),
      payload: { durationSeconds: 10, isShort: false },
    });
    expect((await guest()).statusCode).toBe(200);
  });

  it('shortPreference schlägt die Runner-Heuristik beim Abschließen', async () => {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');

    // 'short' erzwingt Short, obwohl der Runner isShort=false meldet
    const forcedShort = await createQueuedVideo('pref-short');
    await db.update(videos).set({ shortPreference: 'short' }).where(eq(videos.id, forcedShort));
    // 'video' erzwingt Video, obwohl der Runner isShort=true meldet
    const forcedVideo = await createQueuedVideo('pref-video');
    await db.update(videos).set({ shortPreference: 'video' }).where(eq(videos.id, forcedVideo));

    // Claims kommen FIFO (evtl. mit Jobs aus früheren Tests) → über videoId zuordnen
    const prefs = new Map<string, { runnerIsShort: boolean; expected: boolean }>([
      [forcedShort, { runnerIsShort: false, expected: true }],
      [forcedVideo, { runnerIsShort: true, expected: false }],
    ]);
    const done = new Set<string>();
    for (let i = 0; i < 6 && done.size < prefs.size; i++) {
      const claim = await app.inject({
        method: 'POST',
        url: '/api/v1/runner/jobs/claim',
        headers: runnerHeaders(runnerToken),
      });
      const job = claim.json().job as { id: string; videoId: string } | null;
      if (!job) break;
      const pref = prefs.get(job.videoId);
      const complete = await app.inject({
        method: 'POST',
        url: `/api/v1/runner/jobs/${job.id}/complete`,
        headers: runnerHeaders(runnerToken),
        payload: { durationSeconds: 42.5, isShort: pref?.runnerIsShort ?? false },
      });
      expect(complete.statusCode).toBe(200);
      if (pref) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/videos/${job.videoId}`,
          headers: { cookie: adminCookie },
        });
        expect(res.json().isShort).toBe(pref.expected);
        done.add(job.videoId);
      }
    }
    expect(done.size).toBe(prefs.size);
  });

  it('fremde Runner können Jobs anderer nicht manipulieren', async () => {
    const videoId = await createQueuedVideo('fremd-test');
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    const jobId = claim.json().job.id;

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${jobId}/progress`,
      headers: runnerHeaders(secondRunnerToken),
      payload: { progress: 99 },
    });
    expect(res.statusCode).toBe(404);

    // aufräumen
    await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${jobId}/complete`,
      headers: runnerHeaders(runnerToken),
      payload: { durationSeconds: 1, isShort: false },
    });
    void videoId;
  });

  it('Import-Jobs: URL wird durchgereicht, Metadaten landen am Video', async () => {
    const imp = await app.inject({
      method: 'POST',
      url: '/api/v1/videos/import',
      headers: { cookie: adminCookie },
      payload: { channelId, url: 'https://www.youtube.com/watch?v=test123' },
    });
    expect(imp.statusCode).toBe(201);
    const videoId = imp.json().id;
    expect(imp.json().status).toBe('queued');

    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(claim.json().job.type).toBe('import');
    expect(claim.json().job.sourceUrl).toBe('https://www.youtube.com/watch?v=test123');

    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/jobs/${claim.json().job.id}/complete`,
      headers: runnerHeaders(runnerToken),
      payload: {
        durationSeconds: 30,
        isShort: false,
        title: 'Importierter Titel',
        description: 'Beschreibung von der Quelle',
        // Ein überlanger Roh-Tag (> 30 Zeichen, wie ihn yt-dlp liefern kann)
        // darf den GANZEN Complete-Request NICHT mehr scheitern lassen —
        // er wird serverseitig verworfen statt mit 400 abgelehnt.
        tags: ['Import', 'YouTube', 'a'.repeat(45)],
        originalExt: 'mp4',
      },
    });
    expect(complete.statusCode).toBe(200);

    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(video.json().title).toBe('Importierter Titel');
    expect(video.json().tags).toEqual(['import', 'youtube']);
    expect(video.json().status).toBe('ready');
  });

  it('setzt Videos nach 3 Fehlversuchen auf failed', async () => {
    const videoId = await createQueuedVideo('fail-test');

    for (let attempt = 1; attempt <= 3; attempt++) {
      const claim = await app.inject({
        method: 'POST',
        url: '/api/v1/runner/jobs/claim',
        headers: runnerHeaders(runnerToken),
      });
      expect(claim.json().job.videoId).toBe(videoId);
      const fail = await app.inject({
        method: 'POST',
        url: `/api/v1/runner/jobs/${claim.json().job.id}/fail`,
        headers: runnerHeaders(runnerToken),
        payload: { error: `Versuch ${attempt} kaputt` },
      });
      expect(fail.statusCode).toBe(200);
    }

    // kein weiterer Versuch mehr
    const empty = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(empty.json().job).toBeNull();

    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(video.json().status).toBe('failed');
  });
});

describe('Watchdog: hängende Jobs', () => {
  it('gibt frei, was der Runner laut Heartbeat nicht mehr bearbeitet', async () => {
    const videoId = await createQueuedVideo('fallengelassen');
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    const jobId = claim.json().job.id as string;
    expect(claim.json().job.videoId).toBe(videoId);
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const beat = (payload?: object) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/runner/heartbeat',
        headers: runnerHeaders(runnerToken),
        ...(payload ? { payload } : {}),
      });
    const status = async () =>
      (await db.select().from(transcodeJobs).where(eq(transcodeJobs.id, jobId)).get())?.status;

    // frisch geclaimt (Antwort kann noch unterwegs sein) und alte Runner ohne Liste: nichts
    await beat({ jobs: [] });
    expect(await status()).toBe('processing');
    await db
      .update(transcodeJobs)
      .set({ claimedAt: Date.now() - 5 * 60_000 })
      .where(eq(transcodeJobs.id, jobId));
    await beat();
    await beat({ jobs: [jobId] });
    expect(await status()).toBe('processing');

    // Runner neu gestartet: kennt den Job nicht mehr
    expect((await beat({ jobs: [] })).statusCode).toBe(200);
    expect(await status()).toBe('pending');
    // wieder abholen und abschließen lassen, damit er die folgenden Tests nicht stört
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(again.json().job.id).toBe(jobId);
    await db.update(transcodeJobs).set({ status: 'done' }).where(eq(transcodeJobs.id, jobId));
  });

  it('reiht einen Job ohne Fortschritt neu ein, auch wenn der Runner noch lebt', async () => {
    const videoId = await createQueuedVideo('stillstand');
    // Claim setzt status=processing, lastProgressAt=now und frischt den Runner-Heartbeat
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(claim.statusCode).toBe(200);
    const jobId = claim.json().job.id as string;

    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');

    // Stillstand simulieren: letzter Fortschritt vor 40 min — der Runner-Heartbeat
    // bleibt frisch (Claim gerade eben), sodass NUR die neue Stillstands-Regel greift.
    await db
      .update(transcodeJobs)
      .set({ lastProgressAt: Date.now() - 40 * 60_000 })
      .where(eq(transcodeJobs.id, jobId));

    const { requeueStaleJobs } = await import('../src/services/transcodeJobs.js');
    await requeueStaleJobs(app.log);

    // Erster „Fehlversuch" → zurück in die Warteschlange (pending), Runner gelöst
    const job = await db.select().from(transcodeJobs).where(eq(transcodeJobs.id, jobId)).get();
    expect(job?.status).toBe('pending');
    expect(job?.attempts).toBe(1);
    expect(job?.runnerId).toBeNull();

    const video = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: adminCookie },
    });
    expect(video.json().status).toBe('queued');
  });
});

describe('Runner deaktivieren/aktivieren', () => {
  it('deaktivierter Runner bekommt keine neuen Jobs — nach Aktivierung wieder', async () => {
    const before = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/runners',
      headers: { cookie: adminCookie },
    });
    const runner = before.json().find((r: { name: string }) => r.name === 'runner-eins');
    expect(runner.disabled).toBe(false);

    // Sicherstellen, dass überhaupt Arbeit in der Warteschlange liegt
    await createQueuedVideo('deaktiviert-test');

    const off = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/runners/${runner.id}`,
      headers: { cookie: adminCookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);

    // Claim liefert null statt eines Fehlers — der Runner darf ruhig weiterpollen
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json().job).toBeNull();

    const listOff = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/runners',
      headers: { cookie: adminCookie },
    });
    expect(listOff.json().find((r: { id: string }) => r.id === runner.id).disabled).toBe(true);

    // Ein anderer, aktiver Runner bekommt die Arbeit weiterhin
    const other = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(secondRunnerToken),
    });
    expect(other.json().job).not.toBeNull();

    // Wieder aktivieren → nimmt erneut Jobs an
    await createQueuedVideo('wieder-aktiv');
    const on = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/runners/${runner.id}`,
      headers: { cookie: adminCookie },
      payload: { enabled: true },
    });
    expect(on.statusCode).toBe(200);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(runnerToken),
    });
    expect(claim.json().job).not.toBeNull();
  });
});

describe('Alle fehlgeschlagenen Verarbeitungen neu starten', () => {
  it('reiht jedes failed-Video wieder ein', async () => {
    const videoId = await createQueuedVideo('retry-all');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ status: 'failed' }).where(eq(videos.id, videoId));

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/videos/retry-all-failed',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().requeued).toBeGreaterThanOrEqual(1);

    const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
    expect(video?.status).toBe('queued');

    // Kein failed-Video bleibt übrig
    const stillFailed = await db.select().from(videos).where(eq(videos.status, 'failed')).all();
    expect(stillFailed.length).toBe(0);
  });
});

describe('Sammel-Neustart zerstört keine Videos ohne eigene Quelle', () => {
  it('behält die Job-Zeile (edit_spec + Fehler-Log) eines failed Clips', async () => {
    const videoId = await createQueuedVideo('clip-ohne-quelle');
    const { db } = await import('../src/db/index.js');
    const { videos, transcodeJobs } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');

    // Wie ein Clip: weder Original noch Import-Quelle — die Arbeitsanweisung
    // existiert NUR im edit_spec des Jobs.
    await db
      .update(videos)
      .set({ status: 'failed', originalPath: null, importedFrom: null })
      .where(eq(videos.id, videoId));
    await db
      .update(transcodeJobs)
      .set({ status: 'failed', editSpec: '{"kind":"clip"}', error: 'kaputt' })
      .where(eq(transcodeJobs.videoId, videoId));

    const before = await db
      .select()
      .from(transcodeJobs)
      .where(eq(transcodeJobs.videoId, videoId))
      .all();
    expect(before.length).toBeGreaterThan(0);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/videos/retry-all-failed',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().skipped).toBeGreaterThanOrEqual(1);

    // Entscheidend: nichts wurde weggelöscht, das Video bleibt reparierbar
    const after = await db
      .select()
      .from(transcodeJobs)
      .where(eq(transcodeJobs.videoId, videoId))
      .all();
    expect(after.length).toBe(before.length);
    expect(after[0]?.editSpec).toBe('{"kind":"clip"}');
    expect(after[0]?.error).toBe('kaputt');

    const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
    expect(video?.status).toBe('failed');
  });
});
