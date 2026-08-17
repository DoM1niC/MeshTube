// Client für die MediaMTX-Control-API (v3). Liefert Live-Status + Zuschauerzahlen
// und erlaubt das zwangsweise Beenden eines Publishers (Admin-Kill). Die API-URL
// steht in den Instanz-Einstellungen (mediamtxApiUrl, serverseitig erreichbar).

import { getSettings } from '../services/settings.js';

export interface MediaMtxTrack {
  codec: string;
  // je Codec unterschiedlich; Videospuren tragen width/height
  codecProps?: { width?: number; height?: number } | null;
}

export interface MediaMtxPath {
  name: string;
  // gesetzt, wenn ein Publisher aktiv sendet
  source: { type: string; id: string } | null;
  // `ready`/`readyTime`/`tracks`/`bytesReceived` sind in neueren MediaMTX-
  // Versionen deprecated (ersetzt durch online/onlineTime/tracks2/inboundBytes),
  // werden aber weiter befüllt — beide Formen lesen, Helfer unten nutzen.
  ready?: boolean;
  readyTime?: string | null;
  online?: boolean;
  onlineTime?: string | null;
  // Codec-Namen der Spuren, z. B. ["H264", "MPEG-4 Audio"] (deprecated)
  tracks?: string[];
  // Nachfolger mit Codec-Details — Videospuren liefern hier die Auflösung
  tracks2?: MediaMtxTrack[];
  // kumulativ empfangene Bytes (Delta zwischen zwei Abfragen ⇒ Ingest-Bitrate)
  bytesReceived?: number;
  inboundBytes?: number;
  readers: { type: string; id: string }[];
}

export function pathReady(path: MediaMtxPath): boolean {
  return path.online ?? path.ready ?? false;
}

export function pathCodecs(path: MediaMtxPath): string[] {
  return path.tracks2?.length ? path.tracks2.map((t) => t.codec) : (path.tracks ?? []);
}

export function pathBytesReceived(path: MediaMtxPath): number {
  return path.inboundBytes ?? path.bytesReceived ?? 0;
}

// Auflösung direkt aus der Control-API (tracks2.codecProps der Videospur) —
// deckt AV1/H264/H265/VP9 ab und macht ffprobe dafür überflüssig.
export function pathVideoDimensions(
  path: MediaMtxPath,
): { width: number; height: number } | null {
  for (const track of path.tracks2 ?? []) {
    const props = track.codecProps;
    if (props?.width && props?.height) return { width: props.width, height: props.height };
  }
  return null;
}

// Verbindungstyp (source.type) → passender Kick-Endpunkt der Control-API
const KICK_ENDPOINTS: Record<string, string> = {
  rtmpConn: 'rtmpconns',
  rtmpsConn: 'rtmpconns',
  webRTCSession: 'webrtcsessions',
  srtConn: 'srtconns',
  rtspSession: 'rtspsessions',
  rtspsSession: 'rtspsessions',
};

async function apiBase(): Promise<string | null> {
  const { mediamtxApiUrl } = await getSettings();
  const trimmed = mediamtxApiUrl.trim().replace(/\/+$/, '');
  return trimmed || null;
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response | null> {
  const base = await apiBase();
  if (!base) return null;
  try {
    const res = await fetch(base + path, {
      ...init,
      signal: AbortSignal.timeout(4000),
    });
    return res;
  } catch {
    return null;
  }
}

// Alle Pfade mit aktivem Publisher (source != null bzw. ready). Für den Reconciler.
export async function listActivePaths(): Promise<MediaMtxPath[] | null> {
  const res = await apiFetch('/v3/paths/list');
  if (!res || !res.ok) return null;
  try {
    const body = (await res.json()) as { items?: MediaMtxPath[] };
    return body.items ?? [];
  } catch {
    return null;
  }
}

// Einzelnen Pfad abfragen (Zuschauerzahl = readers.length).
export async function getPath(name: string): Promise<MediaMtxPath | null> {
  const res = await apiFetch(`/v3/paths/get/${encodeURIComponent(name)}`);
  if (!res || !res.ok) return null;
  try {
    return (await res.json()) as MediaMtxPath;
  } catch {
    return null;
  }
}

// Aktuelle Zuschauerzahl eines Pfads (0, falls Pfad nicht existiert/offline).
export async function getViewerCount(name: string): Promise<number> {
  const path = await getPath(name);
  return path?.readers?.length ?? 0;
}

// Publisher eines Pfads zwangsweise trennen (Admin „Stream beenden"). Ermittelt
// die Quell-Verbindung und ruft den passenden Kick-Endpunkt auf.
export async function kickPublisher(name: string): Promise<boolean> {
  const path = await getPath(name);
  if (!path?.source) return false;
  const endpoint = KICK_ENDPOINTS[path.source.type];
  if (!endpoint) return false;
  const res = await apiFetch(`/v3/${endpoint}/kick/${encodeURIComponent(path.source.id)}`, {
    method: 'POST',
  });
  return res?.ok ?? false;
}
