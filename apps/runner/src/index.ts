import { AsyncLocalStorage } from 'node:async_hooks';
import { rename, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  appendLog,
  claimJob,
  completeChannelImport,
  completeJob,
  downloadOriginal,
  failChannelImport,
  failJob,
  heartbeat,
  reportProgress,
  uploadResultFile,
  type ClaimedJob,
  type CompleteMeta,
} from './api.js';
import { env } from './env.js';
import { transcribeToVtt } from './whisper.js';
import {
  cutVideo,
  DEFAULT_TRANSCODE_CONFIG,
  generateStoryboard,
  generateThumbnails,
  initHwaccel,
  probe,
  toolVersion,
  transcodeHls,
} from './ffmpeg.js';
import { downloadImport, fetchChannelInfo, fetchImportMetadata, ytDlpAvailable } from './ytdlp.js';

let stopping = false;
let active = 0; // Anzahl gerade laufender Jobs (für sauberes Herunterfahren)
/** IDs der laufenden Video-Jobs — der Heartbeat meldet sie dem Server */
const activeJobs = new Set<string>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function walkFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(abs, base)));
    else files.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return files;
}

// Fortschritt drosseln, damit der Server nicht geflutet wird
function throttledProgress(jobId: string) {
  let lastSent = 0;
  let lastValue = -1;
  return async (percent: number) => {
    const rounded = Math.round(percent);
    if (rounded === lastValue || Date.now() - lastSent < 2000) return;
    lastSent = Date.now();
    lastValue = rounded;
    await reportProgress(jobId, rounded).catch(() => {});
  };
}

// cookies.txt (aus den Instanz-Einstellungen) in das Arbeitsverzeichnis DIESES
// Jobs schreiben. Pro Job statt einmal global, damit parallele Worker
// (CONCURRENCY > 1) sich nicht dieselbe Datei überschreiben. Datei nur für den
// Runner-Nutzer lesbar (0600) — sie enthält Sitzungs-Cookies.
async function writeJobCookies(job: ClaimedJob): Promise<string | null> {
  if (!job.ytdlpCookies) return null;
  const dir = path.join(env.WORK_DIR, job.id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'cookies.txt');
  await writeFile(file, job.ytdlpCookies, { mode: 0o600 });
  console.log(`[Job ${job.id}] yt-dlp-Cookies aus den Instanz-Einstellungen aktiv.`);
  return file;
}

// Kanal-Import: Metadaten + Videoliste holen, Server erledigt den Rest
async function processChannelImport(job: ClaimedJob): Promise<void> {
  // Sync-Läufe kommen im Stundentakt durch dieselbe Funktion. Sie tragen ihre
  // Videos in einen BESTEHENDEN Kanal nach — als „Kanal-Import … angelegt" zu
  // protokollieren, lässt jeden Sync ohne neue Videos wie einen kaputten Import
  // aussehen („0 Video-Importe eingereiht").
  const tag = job.isSync ? 'Kanal-Sync' : 'Kanal-Import';
  console.log(`[${tag} ${job.id}] Start: ${job.sourceUrl}`);
  try {
    if (!ytDlpAvailable()) throw new Error('yt-dlp ist auf diesem Runner nicht installiert.');
    if (!job.sourceUrl) throw new Error('Kanal-Import ohne Quell-URL.');
    const cookiesPath = await writeJobCookies(job);
    const info = await fetchChannelInfo(
      job.sourceUrl,
      job.maxVideos ?? 20,
      job.syncSince,
      job.backfillStart,
      cookiesPath,
      job.contentKind ?? 'all',
      job.shortMaxSeconds ?? DEFAULT_TRANSCODE_CONFIG.shortMaxSeconds,
    );
    if (info.videoUrls.length === 0) {
      // Bei einem Sync-Lauf ist „keine (neuen) Videos" normal → sauber abschließen.
      if (job.isSync) {
        await completeChannelImport(job.id, info);
        console.log(`[${tag} ${job.id}] "${info.name}": keine neuen Videos ✔`);
        return;
      }
      throw new Error('Keine Videos auf der Kanalseite gefunden.');
    }
    const result = await completeChannelImport(job.id, info);
    console.log(
      job.isSync
        ? `[${tag} ${job.id}] "${info.name}": ${result.queued} neue von ${info.videoUrls.length} gelisteten Videos eingereiht ✔`
        : `[${tag} ${job.id}] Kanal "${info.name}" angelegt, ${result.queued} Video-Importe eingereiht ✔`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${tag} ${job.id}] Fehlgeschlagen: ${message}`);
    await failChannelImport(job.id, message).catch(() => {});
  } finally {
    // Kanal-Importe legen sonst kein Arbeitsverzeichnis an — nur die Cookies.
    await rm(path.join(env.WORK_DIR, job.id), { recursive: true, force: true }).catch(() => {});
  }
}

async function processJob(job: ClaimedJob): Promise<void> {
  if (job.type === 'channel-import') {
    return processChannelImport(job);
  }
  const workDir = path.join(env.WORK_DIR, job.id);
  const progress = throttledProgress(job.id);
  // Eigener Log-Kontext pro Job (AsyncLocalStorage): die console-Spiegelung
  // bleibt so auch bei parallelen Jobs (CONCURRENCY > 1) korrekt zugeordnet —
  // ein globales console-Tee würde sich zwischen Jobs gegenseitig überschreiben.
  const logCtx: JobLogCtx = { jobId: job.id, buffer: [], flushing: false };
  // Log periodisch (alle 3 s) ans Server schicken, damit auch LAUFENDE Jobs ihr
  // Log zeigen — sonst käme bei einem Import (wenige Zeilen, danach still) erst
  // beim Abschluss etwas an. flushJobLog postet nur bei vorhandenen Zeilen, in
  // der stillen ffmpeg-Phase entstehen also keine Requests.
  const logFlushTimer = setInterval(() => void flushJobLog(logCtx), 3000);
  await jobLogStore.run(logCtx, async () => {
    console.log(
      `[Job ${job.id}] Start (${job.type}, Video ${job.videoId}, Versuch ${job.attempt})`,
    );
    try {
      await mkdir(workDir, { recursive: true });

      let inputPath: string;
      const meta: CompleteMeta = { durationSeconds: 0, isShort: false };

      if (job.type === 'import') {
        // Import: Metadaten + Video via yt-dlp von der Quell-Plattform holen
        if (!ytDlpAvailable()) {
          throw new Error('yt-dlp ist auf diesem Runner nicht installiert.');
        }
        if (!job.sourceUrl) throw new Error('Import-Job ohne Quell-URL.');
        const cookiesPath = await writeJobCookies(job);
        const imported = await fetchImportMetadata(job.sourceUrl, cookiesPath);
        meta.title = imported.title;
        meta.description = imported.description;
        meta.tags = imported.tags;
        await progress(3);
        inputPath = path.join(workDir, 'original.mp4');
        meta.originalExt = 'mp4';
        await downloadImport(job.sourceUrl, inputPath, cookiesPath);
        await progress(15);
      } else {
        const ext = (job.originalFilename ?? 'original.mp4').split('.').pop() ?? 'mp4';
        inputPath = path.join(workDir, `original.${ext}`);
        await downloadOriginal(job.id, inputPath);
        await progress(5);
      }

      // Untertitel-Job: nur transkribieren + VTT hochladen — keine Transcode-
      // Pipeline, das Video bleibt serverseitig unangetastet (Status ready).
      if (job.type === 'caption') {
        const lang = job.captionLang ?? 'de';
        await progress(10);
        const vttPath = await transcribeToVtt(
          inputPath,
          workDir,
          lang,
          (fraction) => {
            void progress(10 + fraction * 80);
          },
          job.asr,
        );
        const relPath = `captions/${lang}-${Date.now()}.vtt`;
        const absPath = path.join(workDir, relPath);
        await mkdir(path.dirname(absPath), { recursive: true });
        await rename(vttPath, absPath);
        await progress(92);
        await uploadResultFile(job.id, relPath, absPath);
        await completeJob(job.id, { ...meta, captionPath: relPath });
        console.log(`[Job ${job.id}] Untertitel (${lang}) fertig ✔`);
        return;
      }

      const config = job.transcodeConfig ?? DEFAULT_TRANSCODE_CONFIG;
      let info = await probe(inputPath);

      // Vorschaubilder nachrüsten (ältere Videos): nur den Bildstreifen – HLS und
      // Status des Videos bleiben unangetastet.
      if (job.type === 'storyboard') {
        await progress(20);
        const storyboard = await generateStoryboard(inputPath, workDir, info);
        if (storyboard) {
          await progress(85);
          await uploadResultFile(job.id, storyboard.path, path.join(workDir, storyboard.path));
        }
        await completeJob(job.id, {
          durationSeconds: info.durationSeconds,
          isShort: false,
          ...(storyboard ? { storyboard } : {}),
        });
        console.log(
          `[Job ${job.id}] Vorschaubilder ${storyboard ? `(${storyboard.count} Kacheln)` : '– keine möglich'} ✔`,
        );
        return;
      }

      // Schnittauftrag (Studio-Editor): Original kürzen bzw. 9:16-Clip ausschneiden;
      // das Ergebnis ist das NEUE Original und läuft durch die normale Pipeline.
      if (job.type === 'edit' && job.editSpec) {
        const spec = job.editSpec;
        console.log(
          `[Job ${job.id}] Schnitt ${spec.kind}: ${spec.startSeconds.toFixed(1)}s → ${spec.endSeconds.toFixed(1)}s`,
        );
        const cutPath = path.join(workDir, 'original.mp4');
        // Eingabe ggf. erst beiseitelegen (gleicher Name bei .mp4-Quellen)
        const sourcePath = path.join(
          workDir,
          `source.${inputPath.endsWith('.mp4') ? 'mp4' : inputPath.split('.').pop()}`,
        );
        await rename(inputPath, sourcePath);
        await cutVideo(sourcePath, cutPath, spec, info, (fraction) => {
          void progress(5 + fraction * 15);
        });
        await rm(sourcePath, { force: true }).catch(() => {});
        inputPath = cutPath;
        meta.originalExt = 'mp4';
        info = await probe(inputPath);
        await progress(20);
      }

      // Shorts-Erkennung: ≤ konfigurierte Maximaldauer — das Format ist egal
      // (auch 16:9-Clips unter der Grenze sind Shorts; der Uploader kann die
      // Einstufung über shortPreference ohnehin fest vorgeben).
      meta.durationSeconds = info.durationSeconds;
      meta.isShort = info.durationSeconds <= config.shortMaxSeconds;
      meta.width = info.width;
      meta.height = info.height;
      console.log(
        `[Job ${job.id}] ${info.width}x${info.height}, ${info.durationSeconds.toFixed(1)}s` +
          `${meta.isShort ? ' → Short' : ''}`,
      );

      const transcodeStart = job.type === 'import' ? 15 : 5;
      await transcodeHls(
        inputPath,
        workDir,
        info,
        config,
        (fraction) => {
          void progress(transcodeStart + fraction * (80 - transcodeStart));
        },
        meta.isShort,
      );
      await progress(80);

      await generateThumbnails(inputPath, workDir, info.durationSeconds);
      // Vorschaubilder beim Spulen – nicht für Shorts (der Shorts-Feed spult nicht).
      // Scheitert es, bleibt das Video trotzdem fertig (dann eben ohne Vorschau).
      if (!meta.isShort) {
        meta.storyboard =
          (await generateStoryboard(inputPath, workDir, info).catch((err) => {
            console.warn(`[Job ${job.id}] Vorschaubilder fehlgeschlagen: ${err?.message ?? err}`);
            return null;
          })) ?? undefined;
      }
      await progress(88);

      // Ergebnisse hochladen (hls/**, thumbs/** — bei Imports auch das Original)
      const files = (await walkFiles(workDir)).filter(
        (f) =>
          f.startsWith('hls/') ||
          f.startsWith('thumbs/') ||
          ((job.type === 'import' || job.type === 'edit') && f === 'original.mp4'),
      );
      for (const [index, relPath] of files.entries()) {
        await uploadResultFile(job.id, relPath, path.join(workDir, relPath));
        void progress(88 + ((index + 1) / files.length) * 11);
      }

      await completeJob(job.id, meta);
      console.log(`[Job ${job.id}] Fertig ✔`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Job ${job.id}] Fehlgeschlagen: ${message}`);
      // failJob retryt intern über einen kurzen Server-Ausfall hinweg; scheitert es
      // trotzdem, kann der Server den Fehlschlag nicht erfahren → laut loggen. Der
      // Server-Watchdog reiht den Job dann anhand des Fortschritt-Stillstands neu ein.
      await failJob(job.id, message).catch((e) =>
        console.error(`[Job ${job.id}] Konnte Fehlschlag nicht melden: ${e?.message ?? e}`),
      );
    } finally {
      // Periodisches Flushen stoppen + letzten Rest ans Server-Log schicken.
      clearInterval(logFlushTimer);
      await flushJobLog(logCtx);
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// ── Job-Log-Spiegelung (concurrency-safe via AsyncLocalStorage) ──────────
// Jeder Job läuft in seinem eigenen Log-Kontext; die EINMAL installierte
// console-Spiegelung (installJobLogTee) routet jede Ausgabe über den aktuellen
// Async-Kontext in den richtigen Job-Puffer — auch bei parallelen Jobs.
interface JobLogCtx {
  jobId: string;
  buffer: string[];
  flushing: boolean;
}
const jobLogStore = new AsyncLocalStorage<JobLogCtx>();

async function flushJobLog(ctx: JobLogCtx): Promise<void> {
  if (ctx.flushing || ctx.buffer.length === 0) return;
  ctx.flushing = true;
  const lines = ctx.buffer.splice(0, ctx.buffer.length);
  await appendLog(ctx.jobId, lines).catch(() => {});
  ctx.flushing = false;
}

// Einmal beim Start: console.log/error zusätzlich in den Job-Kontext (falls
// vorhanden) spiegeln. Best effort — Logging-Fehler dürfen den Job NIE stören.
function installJobLogTee(): void {
  const origLog = console.log;
  const origErr = console.error;
  const capture = (args: unknown[]): void => {
    const ctx = jobLogStore.getStore();
    if (!ctx) return;
    try {
      ctx.buffer.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
      if (ctx.buffer.length >= 25) void flushJobLog(ctx);
    } catch {
      /* niemals den Job stören */
    }
  };
  console.log = ((...args: unknown[]) => {
    origLog(...args);
    capture(args);
  }) as typeof console.log;
  console.error = ((...args: unknown[]) => {
    origErr(...args);
    capture(args);
  }) as typeof console.error;
}

async function main(): Promise<void> {
  console.log('MeshTube Transcoding-Runner');
  const ffmpeg = toolVersion(env.FFMPEG_PATH);
  const ffprobe = toolVersion(env.FFPROBE_PATH);
  if (!ffmpeg || !ffprobe) {
    console.error(
      `FEHLER: ffmpeg/ffprobe nicht ausführbar (ffmpeg="${env.FFMPEG_PATH}", ffprobe="${env.FFPROBE_PATH}"). ` +
        'Installieren + in den PATH legen — oder FFMPEG_PATH/FFPROBE_PATH auf den absoluten Pfad setzen ' +
        '(z. B. FFMPEG_PATH=/usr/bin/ffmpeg).',
    );
    process.exit(1);
  }
  console.log(`ffmpeg:  ${ffmpeg}`);
  console.log(`ffprobe: ${ffprobe}`);
  const ytdlp = ytDlpAvailable();
  console.log(
    ytdlp ? `yt-dlp:  ${ytdlp}` : 'yt-dlp:  nicht installiert — Import-Jobs werden fehlschlagen',
  );
  initHwaccel(env.HWACCEL, env.VAAPI_DEVICE);

  await mkdir(env.WORK_DIR, { recursive: true });

  // Signal-Handler früh registrieren, damit der Runner auch während der
  // Registrierungs-Retrys (Server noch nicht erreichbar) sauber stoppbar ist.
  const onStopSignal = (sig: string) => {
    if (stopping) {
      // Zweites Signal → sofort beenden. Laufende Jobs bleiben „processing";
      // der Server-Watchdog reiht sie neu ein (bei Importen wird der Download
      // beim nächsten Versuch von vorn wiederholt).
      console.log(`${sig} erneut — sofort beenden`);
      process.exit(0);
    }
    console.log(
      `${sig} — beende, sobald die ${active} laufenden Job(s) fertig sind (erneut = sofort)`,
    );
    stopping = true;
    if (active === 0) process.exit(0);
  };
  process.on('SIGTERM', () => onStopSignal('SIGTERM'));
  process.on('SIGINT', () => onStopSignal('SIGINT'));

  // Registrierung mit Retry statt Crash: einen (noch) nicht erreichbaren Server
  // aussitzen — sonst entsteht unter restart=unless-stopped eine Crash-Restart-
  // Schleife. Der laufende Betrieb (claim/heartbeat) fängt Fehler ohnehin ab.
  let name = '';
  while (!stopping) {
    try {
      ({ name } = await heartbeat([]));
      break;
    } catch (err) {
      console.warn(
        `Server ${env.SERVER_URL} nicht erreichbar (${err instanceof Error ? err.message : err}) — neuer Versuch in ${Math.round(env.POLL_INTERVAL_MS / 1000)}s`,
      );
      await sleep(env.POLL_INTERVAL_MS);
    }
  }
  if (stopping) return;
  console.log(`Registriert als Runner "${name}" bei ${env.SERVER_URL}`);

  const heartbeatTimer = setInterval(() => {
    heartbeat([...activeJobs]).catch((err) =>
      console.warn(`Heartbeat fehlgeschlagen: ${err.message}`),
    );
  }, 15_000);

  installJobLogTee();

  // Worker-Pool: bis zu CONCURRENCY Jobs parallel abarbeiten. Der Server-Claim
  // ist atomar (UPDATE mit Status-Bedingung), daher greift kein Worker denselben
  // Job wie ein anderer.
  async function worker(): Promise<void> {
    while (!stopping) {
      let job: ClaimedJob | null = null;
      try {
        job = await claimJob();
      } catch (err) {
        console.warn(`Claim fehlgeschlagen: ${err instanceof Error ? err.message : err}`);
      }
      if (!job) {
        await sleep(env.POLL_INTERVAL_MS);
        continue;
      }
      active++;
      if (job.type !== 'channel-import') activeJobs.add(job.id);
      try {
        await processJob(job);
      } finally {
        activeJobs.delete(job.id);
        active--;
      }
    }
  }
  console.log(`Worker-Pool: bis zu ${env.CONCURRENCY} Job(s) parallel`);
  await Promise.all(Array.from({ length: env.CONCURRENCY }, () => worker()));

  clearInterval(heartbeatTimer);
}

main().catch((err) => {
  console.error('Runner-Fehler:', err instanceof Error ? err.message : err);
  process.exit(1);
});
