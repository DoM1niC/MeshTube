import { execFile } from 'node:child_process';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../env.js';
import { getSettings } from '../services/settings.js';
import { rtspBaseUrl } from './liveProbe.js';

const execFileAsync = promisify(execFile);

// Nicht bei jedem Reconcile (15 s) ein Standbild greifen — höchstens alle 20 s.
const CAPTURE_INTERVAL_MS = 20_000;
const lastCapture = new Map<string, number>();

// Fehler nur gedrosselt loggen (der Reconciler ruft alle 15 s) — aber NICHT mehr
// still verschlucken: ohne Log ist „warum gibt es kein Standbild?" undiagnostizierbar.
const ERROR_LOG_INTERVAL_MS = 5 * 60_000;
const lastErrorLog = new Map<string, number>();

export function liveThumbnailPath(channelId: string): string {
  return `live/${channelId}/thumb.webp`;
}

function describeError(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { stderr?: string };
  if (e?.code === 'ENOENT') return 'ffmpeg nicht gefunden — auf dem Server-Host installieren';
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim().split('\n').at(-1) : null;
  return (stderr || e?.message || String(err)).slice(0, 200);
}

async function grabFrame(
  inputArgs: string[],
  dir: string,
  tmp: string,
  dst: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  // atomar schreiben (erst tmp, dann rename) — kein halbes Bild ausliefern
  await execFileAsync(
    'ffmpeg',
    ['-y', ...inputArgs, '-frames:v', '1', '-vf', 'scale=640:-2', '-f', 'webp', tmp],
    { timeout: 8000 },
  );
  await rename(tmp, dst);
}

// Ein Standbild des laufenden Streams als Vorschaubild greifen (best effort).
// Quellen-Reihenfolge: RTSP (direkt am MediaMTX, niedrigste Latenz) → HLS
// (öffentliche Wiedergabe-URL — funktioniert auch, wenn MediaMTX extern hinter
// einem HTTPS-Proxy läuft und der RTSP-Port von außen nicht erreichbar ist).
// `force` umgeht die Drossel — für die gestaffelten Erstversuche direkt nach
// dem Live-Gehen (die Karte zeigt sonst bis zum ersten Reconcile den Avatar).
export async function captureThumbnail(
  handle: string,
  channelId: string,
  opts?: { force?: boolean },
): Promise<boolean> {
  const now = Date.now();
  if (!opts?.force && now - (lastCapture.get(channelId) ?? 0) < CAPTURE_INTERVAL_MS) return false;
  lastCapture.set(channelId, now);

  const sources: Array<{ name: string; args: string[] }> = [];
  const rtsp = await rtspBaseUrl();
  if (rtsp)
    sources.push({ name: 'RTSP', args: ['-rtsp_transport', 'tcp', '-i', `${rtsp}/${handle}`] });
  const hlsBase = (await getSettings()).mediamtxHlsUrl.trim().replace(/\/+$/, '');
  if (hlsBase) sources.push({ name: 'HLS', args: ['-i', `${hlsBase}/${handle}/index.m3u8`] });
  if (sources.length === 0) return false;

  const dir = path.join(env.MEDIA_DIR, 'live', channelId);
  const tmp = path.join(dir, 'thumb.tmp.webp');
  const dst = path.join(dir, 'thumb.webp');
  const failures: string[] = [];
  for (const source of sources) {
    try {
      await grabFrame(source.args, dir, tmp, dst);
      lastErrorLog.delete(channelId);
      return true;
    } catch (err) {
      failures.push(`${source.name}: ${describeError(err)}`);
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
  if (now - (lastErrorLog.get(channelId) ?? 0) >= ERROR_LOG_INTERVAL_MS) {
    lastErrorLog.set(channelId, now);
    console.warn(`[live-thumbnail] Kein Standbild für „${handle}" — ${failures.join(' | ')}`);
  }
  return false;
}

export async function deleteThumbnail(channelId: string): Promise<void> {
  lastCapture.delete(channelId);
  lastErrorLog.delete(channelId);
  await rm(path.join(env.MEDIA_DIR, 'live', channelId), { recursive: true, force: true }).catch(
    () => {},
  );
}
