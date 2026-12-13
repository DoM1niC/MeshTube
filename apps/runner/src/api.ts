import type { StoryboardResult } from './ffmpeg.js';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AsrConfig, TranscodeConfig } from '@meshtube/shared';
import { env } from './env.js';
import type { ImportContentKind } from './ytdlp.js';

const base = `${env.SERVER_URL.replace(/\/$/, '')}/api/v1/runner`;

export interface ClaimedJob {
  id: string;
  videoId?: string;
  type: 'transcode' | 'import' | 'edit' | 'caption' | 'storyboard' | 'channel-import';
  sourceUrl: string | null;
  // Zielsprache für 'caption'-Jobs (ISO-Code, z. B. 'de')
  captionLang?: string | null;
  // Spracherkennung des KI-Servers der Instanz (nur 'caption'); null = eigenes Whisper
  asr?: AsrConfig | null;
  maxVideos?: number;
  // Kanal-Import: nur Videos / nur Shorts / alles (Default 'all')
  contentKind?: ImportContentKind;
  // Grenze der Instanz für die Shorts-Einstufung (Sekunden) — der Filter muss
  // dieselbe verwenden wie die Erkennung nach dem Download
  shortMaxSeconds?: number;
  // Kanal-Sync: nur Videos ab diesem Datum (Unix-ms) listen; null = alle
  syncSince?: number | null;
  // Sync-Lauf in bestehenden Kanal → leere Videoliste ist kein Fehler
  isSync?: boolean;
  // Backfill: ab dieser 1-basierten Listenposition weiterlisten (null = neueste)
  backfillStart?: number | null;
  attempt: number;
  originalFilename?: string;
  // Schnittauftrag (type 'edit'): trim = Video kürzen, clip = 9:16-Short erzeugen
  editSpec?: {
    kind: 'trim' | 'clip';
    startSeconds: number;
    endSeconds: number;
    cropX?: number;
    sourceVideoId?: string;
  } | null;
  // Transcode-Parameter aus den Instanz-Einstellungen (nur bei transcode/import)
  transcodeConfig?: TranscodeConfig;
  // cookies.txt (Netscape-Format) für yt-dlp — nur bei import/channel-import
  ytdlpCookies?: string | null;
}

export interface CompleteMeta {
  durationSeconds: number;
  isShort: boolean;
  // Anzeige-Maße der Quelle (nach Rotations-Swap) — der Server speichert sie und
  // baut daraus die PeerTube-taugliche „web-video"-URL im AP-Objekt.
  width?: number;
  height?: number;
  title?: string;
  description?: string;
  tags?: string[];
  originalExt?: string;
  // Caption-Jobs: Pfad der hochgeladenen VTT relativ zu videos/<id>/
  captionPath?: string;
  // Vorschaubilder beim Spulen (Bildstreifen unter thumbs/)
  storyboard?: StoryboardResult;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Transiente Fehler (Server-Neustart hinter nginx → 502/503/504, Netzwerk-Abriss)
// überbrücken: mit steigendem Backoff wiederholen (~45 s Gesamtfenster). So gehen
// beim kurzen Neustart weder Datei-Uploads noch complete/fail verloren. 4xx
// (401/409/400 …) werden NICHT wiederholt — das sind endgültige Antworten.
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 15_000];

interface RequestOpts {
  /** frischer Body je Versuch — nötig für Streams (nur einmal lesbar) */
  bodyFactory?: () => BodyInit;
  /** Timeout je Versuch in ms; 0 = kein Timeout (große Up-/Downloads) */
  timeoutMs?: number;
  /** wie oft transient wiederholt wird (0 = kein Retry; Default: volle Staffel) */
  retries?: number;
}

async function request(
  pathname: string,
  init: RequestInit = {},
  opts: RequestOpts = {},
): Promise<Response> {
  const maxRetries = opts.retries ?? RETRY_DELAYS_MS.length;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0)
      await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]!);
    let res: Response;
    try {
      res = await fetch(`${base}${pathname}`, {
        ...init,
        body: opts.bodyFactory ? opts.bodyFactory() : init.body,
        headers: { authorization: `Bearer ${env.RUNNER_TOKEN}`, ...(init.headers ?? {}) },
        ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        ...(opts.bodyFactory ? { duplex: 'half' } : {}),
      } as RequestInit);
    } catch (err) {
      // Netzwerkfehler / Timeout → transient, erneut versuchen
      lastErr = err;
      continue;
    }
    if (res.status === 401) throw new Error('Runner-Token ungültig oder widerrufen (401).');
    // 5xx = Server-Neustart o. Ä. → wiederholen; Response-Body verwerfen
    if (res.status >= 500) {
      lastErr = new Error(`${pathname} → HTTP ${res.status}`);
      await res.body?.cancel().catch(() => {});
      continue;
    }
    return res; // 2xx und 4xx (außer 401) → der Aufrufer prüft res.ok selbst
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`${pathname} nach ${maxRetries + 1} Versuchen nicht erreichbar`);
}

async function requestJson<T>(
  pathname: string,
  body?: unknown,
  opts: RequestOpts = {},
): Promise<T> {
  const res = await request(
    pathname,
    {
      method: 'POST',
      // content-type nur setzen, wenn es auch einen Body gibt (Fastify lehnt leere JSON-Bodies ab)
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    opts,
  );
  if (!res.ok) {
    throw new Error(`${pathname} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

// Heartbeat + Claim ohne Retry: der 15-s-Timer bzw. die Poll-Loop wiederholen ohnehin.
// `jobs` = was dieser Runner gerade bearbeitet. Der Server gibt daraufhin frei,
// was er ihm noch zuschreibt, der Runner aber nicht mehr kennt (Neustart mitten im Job).
export const heartbeat = (jobs: string[]) =>
  requestJson<{ ok: boolean; name: string }>('/heartbeat', { jobs }, { retries: 0 });

export async function claimJob(): Promise<ClaimedJob | null> {
  // Was dieser Runner kann: Der Server gibt Job-Typen, die ältere Runner nicht
  // kennen (sie nähmen sie als Transcode), nur bei ausdrücklicher Ankündigung heraus.
  const { job } = await requestJson<{ job: ClaimedJob | null }>(
    '/jobs/claim',
    { capabilities: ['storyboard'] },
    { retries: 0 },
  );
  return job;
}

export async function downloadOriginal(jobId: string, destPath: string): Promise<void> {
  const res = await request(`/jobs/${jobId}/original`, {}, { timeoutMs: 0 });
  if (!res.ok || !res.body) throw new Error(`Original-Download fehlgeschlagen (${res.status})`);
  await pipeline(
    Readable.fromWeb(res.body as import('stream/web').ReadableStream),
    createWriteStream(destPath),
  );
}

export async function uploadResultFile(
  jobId: string,
  relPath: string,
  absPath: string,
): Promise<void> {
  // bodyFactory: pro Versuch ein frischer ReadStream (verbrauchter Stream ist
  // nicht wiederholbar); kein Timeout wegen potenziell großer Dateien.
  const res = await request(
    `/jobs/${jobId}/files?path=${encodeURIComponent(relPath)}`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' } },
    {
      bodyFactory: () => Readable.toWeb(createReadStream(absPath)) as unknown as BodyInit,
      timeoutMs: 0,
    },
  );
  if (!res.ok) throw new Error(`Datei-Upload ${relPath} fehlgeschlagen (${res.status})`);
}

// Progress ist unkritisch (throttled, nächster Wert folgt) → kein Retry.
export const reportProgress = (jobId: string, progress: number) =>
  requestJson(`/jobs/${jobId}/progress`, { progress }, { retries: 0 });

// Konsolen-Zeilen dieses Jobs als Transcoding-Log spiegeln. Best effort, kein
// Retry — Logging darf den Job nie ausbremsen oder scheitern lassen.
export const appendLog = (jobId: string, lines: string[]) =>
  requestJson(`/jobs/${jobId}/log`, { lines }, { retries: 0 });

// Complete/Fail sind der einzige Weg, den Endstatus zu melden → voller Retry,
// damit ein kurzer Server-Neustart den Job nicht dauerhaft in „processing" lässt.
export const completeJob = (jobId: string, meta: CompleteMeta) =>
  requestJson(`/jobs/${jobId}/complete`, meta);

export const failJob = (jobId: string, error: string) =>
  requestJson(`/jobs/${jobId}/fail`, { error });

export const completeChannelImport = (
  jobId: string,
  meta: {
    name: string;
    description?: string;
    avatarUrl?: string;
    bannerUrl?: string;
    videoUrls: string[];
  },
) => requestJson<{ channelId: string; queued: number }>(`/channel-imports/${jobId}/complete`, meta);

export const failChannelImport = (jobId: string, error: string) =>
  requestJson(`/channel-imports/${jobId}/fail`, { error });
