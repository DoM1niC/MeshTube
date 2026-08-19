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

/**
 * Womit der Publisher sendet (source.type → unser Kürzel).
 *
 * Der Unterschied ist für die Zuschauer-Seite entscheidend: WebRTC-Ingest
 * (WHIP) bedeutet Sub-Sekunden-Latenz als ausdrückliches Ziel — dort ist HLS
 * kein Fallback, sondern ein anderes Erlebnis (5–10 s Verzögerung). Bei RTMP &
 * Co. ist die Latenz ohnehin im Sekundenbereich, da kostet HLS nichts.
 */
export type IngestProtocol = 'webrtc' | 'rtmp' | 'srt' | 'rtsp';

const INGEST_PROTOCOLS: Record<string, IngestProtocol> = {
  webRTCSession: 'webrtc',
  rtmpConn: 'rtmp',
  rtmpsConn: 'rtmp',
  srtConn: 'srt',
  rtspSession: 'rtsp',
  rtspsSession: 'rtsp',
};

export function pathIngestProtocol(path: MediaMtxPath): IngestProtocol | null {
  const type = path.source?.type;
  return type ? (INGEST_PROTOCOLS[type] ?? null) : null;
}

/**
 * Dasselbe aus dem `protocol`-Feld des Auth-Hook-Payloads. Der Hook liegt im
 * Publish-Pfad und darf deshalb NICHT die Control-API fragen — MediaMTX wartet
 * auf die Antwort und bricht den Publish ab, wenn sie ausbleibt.
 */
const AUTH_PROTOCOLS: Record<string, IngestProtocol> = {
  webrtc: 'webrtc',
  rtmp: 'rtmp',
  rtmps: 'rtmp',
  srt: 'srt',
  rtsp: 'rtsp',
  rtsps: 'rtsp',
};

export function authPayloadIngestProtocol(protocol?: string): IngestProtocol | null {
  return protocol ? (AUTH_PROTOCOLS[protocol.toLowerCase()] ?? null) : null;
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

/**
 * Eine WebRTC-Session der Control-API. Die `inbound*`-Zähler sind für uns das
 * Interessante: Sie beschreiben, was VOM PUBLISHER ankommt (state = 'publish')
 * — Paketverlust und Jitter auf der Ingest-Strecke sieht man nirgends sonst,
 * weder in OBS (UDP blockiert nie, also meldet es „0 dropped") noch in der
 * Netzwerkstatistik beider Enden, wenn die Pakete unterwegs verloren gehen.
 *
 * Ältere Feldnamen (bytesReceived …) werden weiter befüllt; beide Formen lesen.
 */
export interface MediaMtxWebrtcSession {
  id: string;
  created: string;
  path: string;
  /** 'publish' = sendet zu uns, 'read' = Zuschauer */
  state: string;
  remoteAddr?: string;
  /** verrät den Encoder, z. B. „Mozilla/5.0 (OBS-Studio/32.2.2; Linux x86_64)" */
  userAgent?: string;
  inboundBytes?: number;
  inboundRTPPackets?: number;
  inboundRTPPacketsLost?: number;
  inboundRTPPacketsJitter?: number;
  outboundBytes?: number;
  outboundFramesDiscarded?: number;
  // deprecated Aliase
  bytesReceived?: number;
  rtpPacketsReceived?: number;
  rtpPacketsLost?: number;
  rtpPacketsJitter?: number;
}

export function sessionInboundBytes(s: MediaMtxWebrtcSession): number {
  return s.inboundBytes ?? s.bytesReceived ?? 0;
}
export function sessionInboundPackets(s: MediaMtxWebrtcSession): number {
  return s.inboundRTPPackets ?? s.rtpPacketsReceived ?? 0;
}
export function sessionInboundLost(s: MediaMtxWebrtcSession): number {
  return s.inboundRTPPacketsLost ?? s.rtpPacketsLost ?? 0;
}
export function sessionInboundJitter(s: MediaMtxWebrtcSession): number {
  return s.inboundRTPPacketsJitter ?? s.rtpPacketsJitter ?? 0;
}

/** Alle WebRTC-Sessions (Publisher UND Zuschauer) für das Ingest-Monitoring. */
export async function listWebrtcSessions(): Promise<MediaMtxWebrtcSession[] | null> {
  const res = await apiFetch('/v3/webrtcsessions/list');
  if (!res || !res.ok) return null;
  try {
    const body = (await res.json()) as { items?: MediaMtxWebrtcSession[] };
    return body.items ?? [];
  } catch {
    return null;
  }
}

/** HLS-Leser eines Pfads. `remoteAddr` trägt hier die ECHTE Client-IP. */
export interface MediaMtxHlsSession {
  id: string;
  path?: string;
  remoteAddr?: string;
  userAgent?: string;
}

export async function listHlsSessions(): Promise<MediaMtxHlsSession[] | null> {
  const res = await apiFetch('/v3/hlssessions/list');
  if (!res || !res.ok) return null;
  try {
    const body = (await res.json()) as { items?: MediaMtxHlsSession[] };
    return body.items ?? [];
  } catch {
    return null;
  }
}

/**
 * RTMP-Verbindung eines Pfads. TCP kennt keinen Paketverlust — hier gibt es
 * deshalb nur die Bitrate, und genau das ist die Aussage: Wer über RTMP sendet,
 * hat das Verlustproblem konstruktionsbedingt nicht.
 */
export interface MediaMtxRtmpConn {
  id: string;
  path?: string;
  state?: string;
  bytesReceived?: number;
}

export async function listRtmpConns(): Promise<MediaMtxRtmpConn[] | null> {
  const res = await apiFetch('/v3/rtmpconns/list');
  if (!res || !res.ok) return null;
  try {
    const body = (await res.json()) as { items?: MediaMtxRtmpConn[] };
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

// Hinweis: Eine „Zuschauerzahl" gibt es hier bewusst NICHT mehr.
// `readers.length` zählt auch unsere eigenen ffmpeg-Zugriffe und längst
// inaktive HLS-Sessions mit — die richtige Zählung steht in
// services/liveViewers.ts.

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
