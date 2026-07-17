import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getSettings } from '../services/settings.js';

const execFileAsync = promisify(execFile);

export interface StreamProbe {
  width: number;
  height: number;
  fps: number;
}

// ffprobe ist teuer + langsam → Ergebnis je Pfad kurz cachen (Studio pollt alle 3 s).
const PROBE_TTL_MS = 12_000;
const cache = new Map<string, { at: number; promise: Promise<StreamProbe | null> }>();

// RTSP-Basis aus der Control-API-URL ableiten (gleicher Host, Standard-RTSP-Port 8554).
export async function rtspBaseUrl(): Promise<string | null> {
  const { mediamtxApiUrl } = await getSettings();
  try {
    const host = new URL(mediamtxApiUrl).hostname || '127.0.0.1';
    return `rtsp://${host}:8554`;
  } catch {
    return null;
  }
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw || raw === '0/0') return 0;
  const [num, den] = raw.split('/').map(Number);
  if (!num || !den) return 0;
  return Math.round((num / den) * 100) / 100;
}

async function runProbe(handle: string): Promise<StreamProbe | null> {
  const base = await rtspBaseUrl();
  if (!base) return null;
  const url = `${base}/${handle}`;
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-rtsp_transport',
        'tcp',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,avg_frame_rate',
        '-of',
        'json',
        url,
      ],
      { timeout: 5000 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: { width?: number; height?: number; avg_frame_rate?: string }[];
    };
    const s = parsed.streams?.[0];
    if (!s || !s.width || !s.height) return null;
    return { width: s.width, height: s.height, fps: parseFrameRate(s.avg_frame_rate) };
  } catch {
    // ffprobe fehlt/timeout/kein Video → keine Angabe (Frontend zeigt „—")
    return null;
  }
}

// Auflösung + FPS eines laufenden Streams (best effort, gecacht).
export async function probeStream(handle: string): Promise<StreamProbe | null> {
  const now = Date.now();
  const cached = cache.get(handle);
  if (cached && now - cached.at < PROBE_TTL_MS) return cached.promise;
  const promise = runProbe(handle);
  cache.set(handle, { at: now, promise });
  return promise;
}
