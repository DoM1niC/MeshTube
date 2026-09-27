import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getSettings } from '../services/settings.js';

const execFileAsync = promisify(execFile);

export interface StreamProbe {
  width: number;
  height: number;
  fps: number;
}

// ffprobe ist teuer + langsam → Ergebnis je Pfad cachen (Studio pollt alle 3 s).
// Der Stats-Endpunkt darf auf ffprobe NIE warten: sampledAt entstünde sonst
// Sekunden nach dem bytesReceived-Stand und die Bitrate-Delta-Rechnung des
// Clients kippt (zu niedrig / Spike / 0). Deshalb: letztes bekanntes Ergebnis
// sofort liefern, Refresh läuft im Hintergrund.
const PROBE_REFRESH_MS = 12_000;
const lastResult = new Map<string, StreamProbe>();
const lastRun = new Map<string, number>();
const inflight = new Map<string, Promise<void>>();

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

// Fehler nur gedrosselt loggen (der Refresh läuft alle 12 s) — aber nicht
// still verschlucken: ohne Log ist „warum fehlt die Auflösung?" undiagnostizierbar.
const ERROR_LOG_INTERVAL_MS = 5 * 60_000;
const lastErrorLog = new Map<string, number>();

function describeProbeError(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { stderr?: string };
  if (e?.code === 'ENOENT') return 'ffprobe nicht gefunden — auf dem Server-Host installieren';
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim().split('\n').at(-1) : null;
  return (stderr || e?.message || String(err)).slice(0, 200);
}

async function probeSource(inputArgs: string[]): Promise<StreamProbe | null> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      ...inputArgs,
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,avg_frame_rate',
      '-of',
      'json',
    ],
    // AV1/WebRTC-Quellen liefern Keyframes teils erst nach Sekunden — 5 s
    // Timeout verpasste sie und die Auflösung blieb dauerhaft „—".
    { timeout: 10_000 },
  );
  const parsed = JSON.parse(stdout) as {
    streams?: { width?: number; height?: number; avg_frame_rate?: string }[];
  };
  const s = parsed.streams?.[0];
  if (!s || !s.width || !s.height) return null;
  return { width: s.width, height: s.height, fps: parseFrameRate(s.avg_frame_rate) };
}

// Quellen-Kaskade wie beim Standbild (captureThumbnail): RTSP zuerst (direkt
// am MediaMTX, niedrigste Latenz), dann HLS. Der HLS-Weg ist PFLICHT, nicht
// Komfort: Der RTSP-Port ist im Docker-Setup nicht veröffentlicht, und ältere
// ffmpeg-Versionen können AV1 nicht über RTSP depacketieren — beides ließ die
// Auflösung dauerhaft leer, während das Standbild (mit HLS-Fallback) da war.
async function runProbe(handle: string): Promise<StreamProbe | null> {
  const sources: Array<{ name: string; args: string[] }> = [];
  const rtsp = await rtspBaseUrl();
  if (rtsp)
    sources.push({ name: 'RTSP', args: ['-rtsp_transport', 'tcp', '-i', `${rtsp}/${handle}`] });
  const hlsBase = (await getSettings()).mediamtxHlsUrl.trim().replace(/\/+$/, '');
  if (hlsBase) sources.push({ name: 'HLS', args: ['-i', `${hlsBase}/${handle}/index.m3u8`] });

  const failures: string[] = [];
  for (const source of sources) {
    try {
      const result = await probeSource(source.args);
      if (result) {
        lastErrorLog.delete(handle);
        return result;
      }
      failures.push(`${source.name}: kein Videostream im Probe-Ergebnis`);
    } catch (err) {
      failures.push(`${source.name}: ${describeProbeError(err)}`);
    }
  }
  const now = Date.now();
  if (failures.length > 0 && now - (lastErrorLog.get(handle) ?? 0) >= ERROR_LOG_INTERVAL_MS) {
    lastErrorLog.set(handle, now);
    console.warn(`[live-probe] Keine Auflösung für „${handle}" — ${failures.join(' | ')}`);
  }
  return null;
}

// Auflösung + FPS eines laufenden Streams (best effort). Liefert sofort das
// letzte bekannte Ergebnis und stößt bei Bedarf einen Hintergrund-Refresh an —
// blockiert also nie den Aufrufer. Fehlversuche werden nicht gemerkt, damit
// der nächste Turnus erneut probiert (Stream-Anlauf, Keyframe verpasst …).
export function probeStream(handle: string): StreamProbe | null {
  const now = Date.now();
  if (now - (lastRun.get(handle) ?? 0) >= PROBE_REFRESH_MS && !inflight.has(handle)) {
    lastRun.set(handle, now);
    const run = runProbe(handle)
      .then((result) => {
        if (result) lastResult.set(handle, result);
      })
      .finally(() => inflight.delete(handle));
    inflight.set(handle, run);
  }
  return lastResult.get(handle) ?? null;
}

// Beim Streamende aufräumen — sonst zeigt die nächste Session bis zum ersten
// erfolgreichen Probe die Auflösung des VORIGEN Streams.
export function clearProbe(handle: string): void {
  lastResult.delete(handle);
  lastRun.delete(handle);
  lastErrorLog.delete(handle);
}
