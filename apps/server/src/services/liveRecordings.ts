import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import { env, repoRoot } from '../env.js';
import { db } from '../db/index.js';
import { videos } from '../db/schema.js';
import type { DbChannel } from './channels.js';
import type { DbLiveStream } from './liveStreams.js';
import { getSettings } from './settings.js';

const RECORDING_EXTENSIONS = new Set(['.mp4', '.ts', '.mkv', '.fmp4']);

// Neueste Aufnahmedatei eines Pfads finden (MediaMTX schreibt nach
// <recordDir>/<path>/<timestamp>.<ext>). Nur Dateien, die nach Streambeginn
// entstanden sind, kommen infrage.
async function findLatestRecording(
  dir: string,
  since: number,
): Promise<{ file: string; ext: string } | null> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  let best: { file: string; ext: string; mtime: number } | null = null;
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (!RECORDING_EXTENSIONS.has(ext)) continue;
    const full = path.join(dir, name);
    try {
      const info = await stat(full);
      if (!info.isFile()) continue;
      // etwas Toleranz: Datei kann kurz vor startedAt angelegt worden sein
      if (info.mtimeMs < since - 10_000) continue;
      if (!best || info.mtimeMs > best.mtime) {
        best = { file: full, ext, mtime: info.mtimeMs };
      }
    } catch {
      /* Datei verschwand — überspringen */
    }
  }
  return best ? { file: best.file, ext: best.ext } : null;
}

/**
 * Aufnahme eines beendeten Streams als VOD sichern: neueste Aufnahmedatei suchen,
 * als Video-Original nach MEDIA_DIR kopieren und einen normalen Transcode-Job
 * einreihen (identische Pipeline wie ein Upload). Best effort — Fehler bleiben
 * beim Aufrufer folgenlos. Annahme: ein zusammenhängendes Segment pro Stream
 * (großzügige recordSegmentDuration); bei mehreren Segmenten wird das jüngste
 * genommen (dokumentierte v1-Einschränkung).
 */
export async function createVodFromRecording(
  channel: DbChannel,
  stream: DbLiveStream,
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  const recordDir = settings.mediamtxRecordDir.trim();
  if (!recordDir) return;

  // MediaMTX finalisiert das Segment beim not-ready — kurz warten.
  await delay(4000);

  const streamDir = path.isAbsolute(recordDir)
    ? path.join(recordDir, channel.handle)
    : path.join(repoRoot, recordDir, channel.handle);
  const since = stream.startedAt ?? Date.now() - 12 * 60 * 60 * 1000;
  const found = await findLatestRecording(streamDir, since);
  if (!found) {
    log?.info({ channel: channel.handle }, 'Keine Aufnahme zum Speichern gefunden');
    return;
  }

  const ext = found.ext === '.fmp4' ? 'mp4' : found.ext.slice(1);
  const videoId = uuidv7();
  const relPath = `videos/${videoId}/original.${ext}`;
  const absPath = path.join(env.MEDIA_DIR, relPath);
  await mkdir(path.dirname(absPath), { recursive: true });
  await copyFile(found.file, absPath);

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
    createdAt: Date.now(),
  });

  const { createTranscodeJob } = await import('./transcodeJobs.js');
  await createTranscodeJob(videoId);
  const { reindexVideo } = await import('./search.js');
  await reindexVideo(videoId).catch(() => {});
  log?.info({ channel: channel.handle, videoId }, 'Aufnahme als VOD eingereiht');
}
