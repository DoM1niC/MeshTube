import { execFile } from 'node:child_process';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../env.js';
import { rtspBaseUrl } from './liveProbe.js';

const execFileAsync = promisify(execFile);

// Nicht bei jedem Reconcile (15 s) ein Standbild greifen — höchstens alle 20 s.
const CAPTURE_INTERVAL_MS = 20_000;
const lastCapture = new Map<string, number>();

export function liveThumbnailPath(channelId: string): string {
  return `live/${channelId}/thumb.webp`;
}

// Ein Standbild des laufenden Streams als Vorschaubild greifen (best effort).
export async function captureThumbnail(handle: string, channelId: string): Promise<void> {
  const now = Date.now();
  if (now - (lastCapture.get(channelId) ?? 0) < CAPTURE_INTERVAL_MS) return;
  lastCapture.set(channelId, now);

  const base = await rtspBaseUrl();
  if (!base) return;
  const dir = path.join(env.MEDIA_DIR, 'live', channelId);
  const tmp = path.join(dir, 'thumb.tmp.webp');
  const dst = path.join(dir, 'thumb.webp');
  try {
    await mkdir(dir, { recursive: true });
    // atomar schreiben (erst tmp, dann rename) — kein halbes Bild ausliefern
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-rtsp_transport',
        'tcp',
        '-i',
        `${base}/${handle}`,
        '-frames:v',
        '1',
        '-vf',
        'scale=640:-2',
        '-f',
        'webp',
        tmp,
      ],
      { timeout: 8000 },
    );
    await rename(tmp, dst);
  } catch {
    // ffmpeg fehlt / kein Video-Frame / Timeout → Vorschaubild bleibt aus (Avatar-Fallback)
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function deleteThumbnail(channelId: string): Promise<void> {
  lastCapture.delete(channelId);
  await rm(path.join(env.MEDIA_DIR, 'live', channelId), { recursive: true, force: true }).catch(
    () => {},
  );
}
