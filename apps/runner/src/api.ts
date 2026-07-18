import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { TranscodeConfig } from '@meshtube/shared';
import { env } from './env.js';

const base = `${env.SERVER_URL.replace(/\/$/, '')}/api/v1/runner`;

export interface ClaimedJob {
  id: string;
  videoId?: string;
  type: 'transcode' | 'import' | 'channel-import';
  sourceUrl: string | null;
  maxVideos?: number;
  // Kanal-Sync: nur Videos ab diesem Datum (Unix-ms) listen; null = alle
  syncSince?: number | null;
  // Sync-Lauf in bestehenden Kanal → leere Videoliste ist kein Fehler
  isSync?: boolean;
  attempt: number;
  originalFilename?: string;
  // Transcode-Parameter aus den Instanz-Einstellungen (nur bei transcode/import)
  transcodeConfig?: TranscodeConfig;
}

export interface CompleteMeta {
  durationSeconds: number;
  isShort: boolean;
  title?: string;
  description?: string;
  tags?: string[];
  originalExt?: string;
}

async function request(pathname: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.RUNNER_TOKEN}`,
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 401) {
    throw new Error('Runner-Token ungültig oder widerrufen (401).');
  }
  return res;
}

async function requestJson<T>(pathname: string, body?: unknown): Promise<T> {
  const res = await request(pathname, {
    method: 'POST',
    // content-type nur setzen, wenn es auch einen Body gibt (Fastify lehnt leere JSON-Bodies ab)
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${pathname} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export const heartbeat = () => requestJson<{ ok: boolean; name: string }>('/heartbeat');

export async function claimJob(): Promise<ClaimedJob | null> {
  const { job } = await requestJson<{ job: ClaimedJob | null }>('/jobs/claim');
  return job;
}

export async function downloadOriginal(jobId: string, destPath: string): Promise<void> {
  const res = await request(`/jobs/${jobId}/original`);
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
  const res = await request(`/jobs/${jobId}/files?path=${encodeURIComponent(relPath)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: Readable.toWeb(createReadStream(absPath)) as unknown as BodyInit,
    // @ts-expect-error duplex wird von undici benötigt, fehlt aber im DOM-Typ
    duplex: 'half',
  });
  if (!res.ok) throw new Error(`Datei-Upload ${relPath} fehlgeschlagen (${res.status})`);
}

export const reportProgress = (jobId: string, progress: number) =>
  requestJson(`/jobs/${jobId}/progress`, { progress });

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
