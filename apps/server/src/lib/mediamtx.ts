// Client für die MediaMTX-Control-API (v3). Liefert Live-Status + Zuschauerzahlen,
// trennt Publisher (Admin-Kill) und einzelne Zuschauer (Widerruf), und pflegt die
// Pfad-Konfiguration für Multistreaming (`forward`). Die API-URL steht in den
// Instanz-Einstellungen (mediamtxApiUrl, serverseitig erreichbar).
//
// Endpunktnamen: MediaMTX 1.21 hat die Listen umbenannt (`/v3/webrtc/sessions`
// statt `/v3/webrtcsessions` usw.) und bedient die alten Namen nur noch aus
// Kompatibilität. Gefragt wird zuerst der neue Name; antwortet eine ältere
// MediaMTX dort mit 404, kommt der alte dran (`apiFetchCompat`).

import { getSettings } from '../services/settings.js';

export interface MediaMtxTrack {
  codec: string;
  // je Codec unterschiedlich; Videospuren tragen width/height
  codecProps?: { width?: number; height?: number } | null;
}

export interface MediaMtxPath {
  name: string;
  /** Name der Pfad-Konfiguration (`all_others` oder eine eigene, z. B. für Multistreaming) */
  confName?: string;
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
  /** deprecated seit Ende Nov. 2026 — Nachfolger `listPathReaders()` bzw. `readerCount` */
  readers?: MediaMtxPathReader[];
  readerCount?: number;
}

export interface MediaMtxPathReader {
  type: string;
  id: string;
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
export function pathVideoDimensions(path: MediaMtxPath): { width: number; height: number } | null {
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
 * kein Fallback, sondern ein anderes Erlebnis (5–10 s Verzögerung). Für MoQ gilt
 * dasselbe. Bei RTMP & Co. ist die Latenz ohnehin im Sekundenbereich, da kostet
 * HLS nichts.
 */
export type IngestProtocol = 'webrtc' | 'rtmp' | 'srt' | 'rtsp' | 'moq';

const INGEST_PROTOCOLS: Record<string, IngestProtocol> = {
  webRTCSession: 'webrtc',
  rtmpConn: 'rtmp',
  rtmpsConn: 'rtmp',
  srtConn: 'srt',
  rtspSession: 'rtsp',
  rtspsSession: 'rtsp',
  moqSession: 'moq',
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
  moq: 'moq',
};

export function authPayloadIngestProtocol(protocol?: string): IngestProtocol | null {
  return protocol ? (AUTH_PROTOCOLS[protocol.toLowerCase()] ?? null) : null;
}

/**
 * Verbindungstyp (source.type bzw. readers[].type) → Kick-Endpunkt, neuer und
 * alter Name. `rtspConn`/`rtspsConn` fehlen bewusst: Dort gibt es keinen
 * Kick, getrennt wird die zugehörige Session. `hidden` (interne Leser) ebenso.
 */
const KICK_ENDPOINTS: Record<string, { current: string; legacy: string | null }> = {
  webRTCSession: { current: 'webrtc/sessions', legacy: 'webrtcsessions' },
  hlsSession: { current: 'hls/sessions', legacy: 'hlssessions' },
  rtmpConn: { current: 'rtmp/conns', legacy: 'rtmpconns' },
  rtmpsConn: { current: 'rtmps/conns', legacy: 'rtmpsconns' },
  srtConn: { current: 'srt/conns', legacy: 'srtconns' },
  rtspSession: { current: 'rtsp/sessions', legacy: 'rtspsessions' },
  rtspsSession: { current: 'rtsps/sessions', legacy: 'rtspssessions' },
  moqSession: { current: 'moq/sessions', legacy: 'moqsessions' },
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

/** Neuer Endpunktname zuerst, bei 404 (MediaMTX < 1.21) der alte. */
async function apiFetchCompat(
  current: string,
  legacy: string | null,
  init?: RequestInit,
): Promise<Response | null> {
  const res = await apiFetch(current, init);
  if (res?.status === 404 && legacy) return apiFetch(legacy, init);
  return res;
}

async function listItems<T>(current: string, legacy: string | null): Promise<T[] | null> {
  const res = await apiFetchCompat(current, legacy);
  if (!res || !res.ok) return null;
  try {
    const body = (await res.json()) as { items?: T[] };
    return body.items ?? [];
  } catch {
    return null;
  }
}

// Alle Pfade mit aktivem Publisher (source != null bzw. ready). Für den Reconciler.
export async function listActivePaths(): Promise<MediaMtxPath[] | null> {
  return listItems<MediaMtxPath>('/v3/paths/list', null);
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
  return listItems<MediaMtxWebrtcSession>('/v3/webrtc/sessions/list', '/v3/webrtcsessions/list');
}

/**
 * HLS-Leser eines Pfads. `remoteAddr` trägt hier die ECHTE Client-IP.
 *
 * Seit MediaMTX 1.18 ist eine HLS-Session wirklich EIN Player: Sie entsteht beim
 * Abruf der Multivariant-Playlist und reist danach als Query-Parameter bzw.
 * Cookie mit; nach 30 s ohne Anfrage räumt MediaMTX sie ab.
 */
export interface MediaMtxHlsSession {
  id: string;
  path?: string;
  remoteAddr?: string;
  userAgent?: string;
}

export async function listHlsSessions(): Promise<MediaMtxHlsSession[] | null> {
  return listItems<MediaMtxHlsSession>('/v3/hls/sessions/list', '/v3/hlssessions/list');
}

/** MoQ-Session (WebTransport bzw. natives QUIC). 'idle' = noch im Handshake. */
export interface MediaMtxMoqSession {
  id: string;
  path?: string;
  state?: 'idle' | 'read' | 'publish';
  remoteAddr?: string;
  userAgent?: string;
  inboundBytes?: number;
}

export async function listMoqSessions(): Promise<MediaMtxMoqSession[] | null> {
  return listItems<MediaMtxMoqSession>('/v3/moq/sessions/list', '/v3/moqsessions/list');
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
  inboundBytes?: number;
  /** deprecated Alias von inboundBytes */
  bytesReceived?: number;
}

/** RTMP- und RTMPS-Verbindungen zusammen (zwei getrennte Listen in MediaMTX). */
export async function listRtmpConns(): Promise<MediaMtxRtmpConn[] | null> {
  const [plain, secure] = await Promise.all([
    listItems<MediaMtxRtmpConn>('/v3/rtmp/conns/list', '/v3/rtmpconns/list'),
    listItems<MediaMtxRtmpConn>('/v3/rtmps/conns/list', '/v3/rtmpsconns/list'),
  ]);
  if (plain === null && secure === null) return null;
  return [...(plain ?? []), ...(secure ?? [])];
}

// Einzelnen Pfad abfragen.
export async function getPath(name: string): Promise<MediaMtxPath | null> {
  const res = await apiFetch(`/v3/paths/get/${encodeURIComponent(name)}`);
  if (!res || !res.ok) return null;
  try {
    return (await res.json()) as MediaMtxPath;
  } catch {
    return null;
  }
}

/**
 * ALLE Leser eines Pfads samt Typ und ID. Seit Ende Nov. 2026 eine eigene,
 * seitenweise Liste — `readers` im Pfad ist deprecated und fällt später weg.
 * Ältere MediaMTX kennen sie nicht (404, wie ein unbekannter Pfad): dann
 * `readers` aus dem Pfad. null = API weg bzw. Pfad unbekannt.
 */
export async function listPathReaders(name: string): Promise<MediaMtxPathReader[] | null> {
  const items: MediaMtxPathReader[] = [];
  for (let page = 0; page < 50; page++) {
    const res = await apiFetch(
      `/v3/paths/readers/list?path=${encodeURIComponent(name)}&page=${page}&itemsPerPage=1000`,
    );
    if (!res) return null;
    if (res.status === 404 && page === 0) return (await getPath(name))?.readers ?? null;
    if (!res.ok) return null;
    try {
      const body = (await res.json()) as { items?: MediaMtxPathReader[]; pageCount?: number };
      items.push(...(body.items ?? []));
      if (page + 1 >= (body.pageCount ?? 1)) break;
    } catch {
      return null;
    }
  }
  return items;
}

// Hinweis: Eine „Zuschauerzahl" gibt es hier bewusst NICHT mehr.
// `readers.length` zählt auch unsere eigenen ffmpeg-Zugriffe und längst
// inaktive HLS-Sessions mit — die richtige Zählung steht in
// services/liveViewers.ts.

/** Kann diese Verbindung (source.type bzw. readers[].type) getrennt werden? */
export function isKickable(type: string): boolean {
  return type in KICK_ENDPOINTS;
}

/**
 * Eine Verbindung trennen. `type` ist der MediaMTX-Typ aus `source.type` bzw.
 * `readers[].type`, `id` die zugehörige Session-/Verbindungs-ID.
 */
export async function kickConnection(type: string, id: string): Promise<boolean> {
  const endpoint = KICK_ENDPOINTS[type];
  if (!endpoint) return false;
  const encoded = encodeURIComponent(id);
  const res = await apiFetchCompat(
    `/v3/${endpoint.current}/kick/${encoded}`,
    endpoint.legacy ? `/v3/${endpoint.legacy}/kick/${encoded}` : null,
    { method: 'POST' },
  );
  return res?.ok ?? false;
}

// Publisher eines Pfads zwangsweise trennen (Admin „Stream beenden"). Ermittelt
// die Quell-Verbindung und ruft den passenden Kick-Endpunkt auf.
export async function kickPublisher(name: string): Promise<boolean> {
  const path = await getPath(name);
  if (!path?.source) return false;
  return kickConnection(path.source.type, path.source.id);
}

// ── Pfad-Konfiguration (Multistreaming) ───────────────────────────────────
//
// Gemessen an MediaMTX (Nov. 2026): Eine Pfad-Konfiguration für einen laufenden
// Pfad anlegen, ihr `forward` ändern/leeren und sie wieder löschen trennt den
// Publisher NICHT (gleiche Quelle, gleiche onlineTime). `alwaysAvailable` an
// einem laufenden Pfad umschalten dagegen schon — das fassen wir nicht an.
// Per API angelegte Konfigurationen hält MediaMTX nur im Speicher; nach einem
// Neustart legt der Reconciler sie neu an.

export interface MediaMtxForwardTarget {
  dest: string;
  /** Bearer-Token bei WHIP-Zielen (whip:// bzw. whips://) */
  whipBearerToken?: string;
}

export interface MediaMtxPathConf {
  name: string;
  forward?: MediaMtxForwardTarget[];
  /** Befehl beim Anlegen der Konfiguration (Ton-Brücke: ffmpeg) */
  runOnInit?: string;
  runOnInitRestart?: boolean;
  record?: boolean;
  runOnAvailable?: string;
  runOnUnavailable?: string;
}

/** Pfadnamen segmentweise kodieren — interne Pfade enthalten „/" (`_restream/<handle>`). */
function encodePathName(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/');
}

/** Eine Pfad-Konfiguration lesen. undefined = gibt es nicht, null = API weg. */
export async function getPathConfig(name: string): Promise<MediaMtxPathConf | undefined | null> {
  const res = await apiFetch(`/v3/config/paths/get/${encodePathName(name)}`);
  if (!res) return null;
  if (res.status === 404) return undefined;
  if (!res.ok) return null;
  try {
    return (await res.json()) as MediaMtxPathConf;
  } catch {
    return null;
  }
}

/** Alle Pfad-Konfigurationen (eigene + aus der mediamtx.yml). null = API weg. */
export async function listPathConfigs(): Promise<MediaMtxPathConf[] | null> {
  const items: MediaMtxPathConf[] = [];
  for (let page = 0; page < 50; page++) {
    const res = await apiFetch(`/v3/config/paths/list?page=${page}&itemsPerPage=500`);
    if (!res || !res.ok) return null;
    try {
      const body = (await res.json()) as { items?: MediaMtxPathConf[]; pageCount?: number };
      items.push(...(body.items ?? []));
      if (page + 1 >= (body.pageCount ?? 1)) break;
    } catch {
      return null;
    }
  }
  return items;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** `forward` eines Pfads setzen; legt die Konfiguration bei Bedarf an. */
export async function setPathForward(
  name: string,
  forward: MediaMtxForwardTarget[],
  exists: boolean,
): Promise<boolean> {
  return setPathConfig(name, { forward }, exists);
}

/**
 * Felder einer Pfad-Konfiguration setzen; legt sie bei Bedarf an. `exists`
 * ist nur der Startversuch: Ein PATCH auf eine verschwundene Konfiguration
 * (MediaMTX neu gestartet) fällt auf Anlegen zurück, ein Anlegen auf eine
 * schon vorhandene auf PATCH.
 */
export async function setPathConfig(
  name: string,
  conf: Omit<MediaMtxPathConf, 'name'>,
  exists: boolean,
): Promise<boolean> {
  const encoded = encodePathName(name);
  const body = JSON.stringify(conf);
  const patch = () =>
    apiFetch(`/v3/config/paths/patch/${encoded}`, { method: 'PATCH', headers: JSON_HEADERS, body });
  const add = () =>
    apiFetch(`/v3/config/paths/add/${encoded}`, { method: 'POST', headers: JSON_HEADERS, body });
  if (exists) {
    const res = await patch();
    if (res?.status !== 404) return res?.ok ?? false;
    return (await add())?.ok ?? false;
  }
  const res = await add();
  // „path already exists" (z. B. aus der mediamtx.yml) → nur die Felder setzen
  if (res?.status === 400) return (await patch())?.ok ?? false;
  return res?.ok ?? false;
}

/** Eigene Pfad-Konfiguration entfernen (404 = schon weg, zählt als Erfolg). */
export async function deletePathConfig(name: string): Promise<boolean> {
  const res = await apiFetch(`/v3/config/paths/delete/${encodePathName(name)}`, {
    method: 'DELETE',
  });
  return res !== null && (res.ok || res.status === 404);
}

/** Zustand eines Weiterleitungsziels. `pos` ist 1-basiert in Konfigurationsreihenfolge. */
export interface MediaMtxForwardDest {
  id: string;
  pos: number;
  state: 'idle' | 'forwarding' | 'error';
  lastError?: string;
  outboundBytes?: number;
}

/** Weiterleitungen eines Pfads. [] = keine; null = API weg bzw. Pfad unbekannt. */
export async function listForwardDests(path: string): Promise<MediaMtxForwardDest[] | null> {
  const res = await apiFetch(`/v3/paths/forward-dests/list?path=${encodeURIComponent(path)}`);
  if (!res) return null;
  // Ohne Leser/Publisher gibt es den Pfad in MediaMTX nicht — dann gibt es
  // auch nichts weiterzuleiten.
  if (res.status === 404 || res.status === 400) return [];
  if (!res.ok) return null;
  try {
    const body = (await res.json()) as { items?: MediaMtxForwardDest[] };
    return body.items ?? [];
  } catch {
    return null;
  }
}
