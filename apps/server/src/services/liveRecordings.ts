import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import { env, repoRoot } from '../env.js';
import { db } from '../db/index.js';
import { videos } from '../db/schema.js';
import type { DbChannel } from './channels.js';
import type { DbLiveStream } from './liveStreams.js';
import { getSettings } from './settings.js';

const execFileAsync = promisify(execFile);

// Markierung, damit completeJob erkennt: dieses Video ist eine Livestream-Aufnahme
export const VOD_SOURCE_MARKER = 'live-recording';

const RECORDING_EXTENSIONS = new Set(['.mp4', '.ts', '.mkv', '.fmp4']);

// Aufnahmedateien eines Pfads finden (MediaMTX schreibt nach
// <recordDir>/<path>/<timestamp>.<ext>), chronologisch, seit Streambeginn.
async function findRecordings(
  dir: string,
  since: number,
): Promise<{ file: string; ext: string }[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const found: { file: string; ext: string; mtime: number }[] = [];
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (!RECORDING_EXTENSIONS.has(ext)) continue;
    const full = path.join(dir, name);
    try {
      const info = await stat(full);
      if (info.isFile() && info.mtimeMs >= since - 10_000) {
        found.push({ file: full, ext, mtime: info.mtimeMs });
      }
    } catch {
      /* Datei verschwand */
    }
  }
  found.sort((a, b) => a.mtime - b.mtime);
  return found.map(({ file, ext }) => ({ file, ext }));
}

// Mehrere Segmente per ffmpeg-concat-Demuxer verlustfrei zusammenfügen (-c copy).
async function concatSegments(segments: string[], outPath: string): Promise<boolean> {
  const listPath = `${outPath}.concat.txt`;
  const listBody = segments.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n');
  try {
    await writeFile(listPath, listBody, 'utf8');
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath],
      { timeout: 120_000 },
    );
    return true;
  } catch {
    return false;
  } finally {
    await rm(listPath, { force: true }).catch(() => {});
  }
}

/**
 * Aufnahme eines beendeten Streams als VOD sichern: alle Segmente seit Streambeginn
 * zusammenfügen (bzw. das einzelne Segment kopieren), als Video-Original nach
 * MEDIA_DIR legen und einen normalen Transcode-Job einreihen (identische Pipeline
 * wie ein Upload). Best effort — Fehler bleiben beim Aufrufer folgenlos.
 */
export async function createVodFromRecording(
  channel: DbChannel,
  stream: DbLiveStream,
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  const recordDir = settings.mediamtxRecordDir.trim();
  if (!recordDir) return;

  // MediaMTX finalisiert das letzte Segment beim not-ready — kurz warten.
  await delay(4000);

  const streamDir = path.isAbsolute(recordDir)
    ? path.join(recordDir, channel.handle)
    : path.join(repoRoot, recordDir, channel.handle);
  const since = stream.startedAt ?? Date.now() - 12 * 60 * 60 * 1000;
  const segments = await findRecordings(streamDir, since);
  if (segments.length === 0) {
    log?.info({ channel: channel.handle }, 'Keine Aufnahme zum Speichern gefunden');
    return;
  }

  const videoId = uuidv7();
  const videoDir = path.join(env.MEDIA_DIR, 'videos', videoId);
  await mkdir(videoDir, { recursive: true });

  let relPath: string;
  if (segments.length === 1) {
    const ext = segments[0]!.ext === '.fmp4' ? 'mp4' : segments[0]!.ext.slice(1);
    relPath = `videos/${videoId}/original.${ext}`;
    await copyFile(segments[0]!.file, path.join(env.MEDIA_DIR, relPath));
  } else {
    // mehrere Segmente → zusammenfügen; scheitert das, das jüngste Segment nehmen
    relPath = `videos/${videoId}/original.mp4`;
    const ok = await concatSegments(
      segments.map((s) => s.file),
      path.join(env.MEDIA_DIR, relPath),
    );
    if (!ok) {
      const last = segments[segments.length - 1]!;
      const ext = last.ext === '.fmp4' ? 'mp4' : last.ext.slice(1);
      relPath = `videos/${videoId}/original.${ext}`;
      await copyFile(last.file, path.join(env.MEDIA_DIR, relPath));
      log?.warn({ channel: channel.handle }, 'Segment-Concat fehlgeschlagen — nur letztes Segment');
    }
  }

  const startedLabel = new Date(stream.startedAt ?? Date.now()).toLocaleString('de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  await db.insert(videos).values({
    id: videoId,
    channelId: channel.id,
    title: (stream.title || `Livestream vom ${startedLabel}`).slice(0, 120),
    description: stream.description.slice(0, 5000),
    // Aufnahmen landen erst als „nicht gelistet" — der Streamer entscheidet über die Veröffentlichung
    visibility: 'unlisted',
    status: 'queued',
    originalPath: relPath,
    // Marker: completeJob benachrichtigt danach den Kanal-Inhaber („VOD bereit")
    importedFrom: VOD_SOURCE_MARKER,
    // Session-Verknüpfung fürs Chat-Replay (Nachrichten-Offsets rechnen gegen startedAt)
    liveStreamId: stream.id,
    liveStartedAt: stream.startedAt ?? null,
    createdAt: Date.now(),
  });

  const { createTranscodeJob } = await import('./transcodeJobs.js');
  await createTranscodeJob(videoId);
  const { reindexVideo } = await import('./search.js');
  await reindexVideo(videoId).catch(() => {});
  log?.info(
    { channel: channel.handle, videoId, segments: segments.length },
    'Aufnahme als VOD eingereiht',
  );
}
