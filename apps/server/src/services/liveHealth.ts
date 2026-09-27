/**
 * Ingest-Gesundheit eines Livestreams — was AUF DEM WEG zum Server passiert.
 *
 * Warum es das braucht: Beim Senden per WHIP (WebRTC/UDP) blockiert nichts,
 * wenn Pakete verloren gehen. OBS meldet deshalb seelenruhig „Ausgelassene
 * Frames 0 (0,0 %)", die Netzwerkstatistik auf beiden Seiten zeigt null Fehler
 * — und trotzdem kommt beim Zuschauer ein löchriger Bitstrom an, aus dem der
 * Decoder kein Keyframe mehr zusammenbaut. Bis hierher war das nur im
 * MediaMTX-Log zu sehen; der Streamer hatte keine Chance, es zu bemerken.
 *
 * Die Zahlen kommen aus der MediaMTX-Control-API (inbound-RTP-Zähler der
 * Publisher-Session) und werden hier zu Raten verrechnet: Die API liefert
 * KUMULATIVE Werte, interessant ist aber die Veränderung pro Sekunde.
 *
 * Gehalten wird alles IN MEMORY (Ringpuffer je Kanal). Das ist Absicht: Die
 * Daten sind nur während des Streams interessant, altern binnen Minuten und
 * wären als Tabelle ein Schreibvorgang alle paar Sekunden pro Stream — für
 * einen Verlauf, den nach dem Stream niemand mehr ansieht.
 */

import type { LiveIngestHealth, LiveIngestSample, LiveIngestWarning } from '@meshtube/shared';
import {
  listActivePaths,
  listRtmpConns,
  listWebrtcSessions,
  pathCodecs,
  pathIngestProtocol,
  pathReady,
  pathVideoDimensions,
  sessionInboundBytes,
  sessionInboundJitter,
  sessionInboundLost,
  sessionInboundPackets,
  type MediaMtxPath,
} from '../lib/mediamtx.js';
import { countViewers } from './liveViewers.js';
import { getSettings } from './settings.js';

/** Verlauf: 240 Punkte × ~15 s ≈ 1 h. Reicht für „seit wann ruckelt es?". */
const MAX_SAMPLES = 240;

/** Kürzester Abstand zwischen zwei Messungen (ein offenes Dashboard pollt schneller). */
const MIN_SAMPLE_MS = 4000;

/**
 * Ab hier ist Paketverlust nicht mehr Kosmetik: Bei fragmentierten Videoframes
 * (AV1/H.265 mit großen OBUs/NALs) zerstört EIN fehlendes Paket den ganzen
 * Frame, und ohne Retransmission ist er endgültig weg. 0,1 % klingt nach nichts
 * und heißt bei 60 fps trotzdem: mehrmals pro Minute ein kaputtes Bild.
 */
const LOSS_WARN_PERCENT = 0.1;
const LOSS_CRITICAL_PERCENT = 1;

/** Jitter jenseits davon führt zu Rucklern, auch ohne Verlust. */
const JITTER_WARN_MS = 50;

interface Counters {
  at: number;
  /** Session-/Verbindungs-ID: wechselt sie, sind die Zähler zurückgesetzt */
  sourceId: string;
  bytes: number;
  packets: number;
  lost: number;
}

interface ChannelHealth {
  samples: LiveIngestSample[];
  last: Counters | null;
}

const byChannel = new Map<string, ChannelHealth>();

function entry(channelId: string): ChannelHealth {
  let e = byChannel.get(channelId);
  if (!e) {
    e = { samples: [], last: null };
    byChannel.set(channelId, e);
  }
  return e;
}

/** Beim Streamende aufräumen — sonst wächst die Map über die Laufzeit. */
export function clearLiveHealth(channelId: string): void {
  byChannel.delete(channelId);
}

/** Momentaufnahme aus der Control-API, bevor sie zu Raten verrechnet wird. */
interface Snapshot {
  sourceId: string;
  bytes: number;
  packets: number;
  lost: number;
  jitterMs: number;
  encoder: string;
  viewers: number;
}

function snapshotFor(
  handle: string,
  path: MediaMtxPath,
  sessions: Awaited<ReturnType<typeof listWebrtcSessions>>,
  rtmpConns: Awaited<ReturnType<typeof listRtmpConns>>,
  viewers: number,
): Snapshot | null {
  const protocol = pathIngestProtocol(path);

  if (protocol === 'webrtc') {
    const pub = sessions?.find((s) => s.path === handle && s.state === 'publish');
    if (!pub) return null;
    return {
      sourceId: pub.id,
      bytes: sessionInboundBytes(pub),
      packets: sessionInboundPackets(pub),
      lost: sessionInboundLost(pub),
      // MediaMTX liefert Jitter in RTP-Timestamp-Einheiten (1/90000 s bei Video)
      jitterMs: sessionInboundJitter(pub) / 90,
      encoder: pub.userAgent ?? '',
      viewers,
    };
  }

  // Nicht-WebRTC: nur Bitrate. TCP-Transporte verlieren keine Pakete — ein
  // Verlustwert von 0 wäre hier keine Messung, sondern eine Eigenschaft.
  const conn = rtmpConns?.find((c) => c.path === handle && c.state !== 'read');
  return {
    sourceId: conn?.id ?? `path:${handle}`,
    bytes: conn?.bytesReceived ?? path.inboundBytes ?? path.bytesReceived ?? 0,
    packets: 0,
    lost: 0,
    jitterMs: 0,
    encoder: '',
    viewers,
  };
}

/**
 * Einen Messpunkt je laufendem Stream ziehen. Wird vom 15-s-Reconciler
 * aufgerufen und zusätzlich vom Dashboard-Endpunkt (dort feiner, aber nie
 * öfter als MIN_SAMPLE_MS).
 */
export async function sampleLiveHealth(
  handlesById: Map<string, string>,
  now = Date.now(),
): Promise<void> {
  if (handlesById.size === 0) return;
  const settings = await getSettings();
  if (!settings.livestreamingEnabled) return;

  const due = [...handlesById].filter(([channelId]) => {
    const last = entry(channelId).last;
    return !last || now - last.at >= MIN_SAMPLE_MS;
  });
  if (due.length === 0) return;

  const paths = await listActivePaths();
  if (paths === null) return; // Control-API weg: lieber keine Daten als falsche
  const needsWebrtc = paths.some((p) => pathIngestProtocol(p) === 'webrtc');
  const needsRtmp = paths.some((p) => {
    const proto = pathIngestProtocol(p);
    return proto !== null && proto !== 'webrtc';
  });
  const [sessions, rtmpConns] = await Promise.all([
    needsWebrtc ? listWebrtcSessions() : Promise.resolve(null),
    needsRtmp ? listRtmpConns() : Promise.resolve(null),
  ]);

  for (const [channelId, handle] of due) {
    const path = paths.find((p) => p.name === handle && pathReady(p));
    const e = entry(channelId);
    if (!path) {
      e.last = null; // Stream weg: Zähler nicht über die Pause hinweg verrechnen
      continue;
    }
    const snap = snapshotFor(handle, path, sessions, rtmpConns, await countViewers(handle));
    if (!snap) continue;

    const prev = e.last;
    e.last = {
      at: now,
      sourceId: snap.sourceId,
      bytes: snap.bytes,
      packets: snap.packets,
      lost: snap.lost,
    };
    // Erster Punkt oder neue Session ⇒ kein Delta bildbar. Ein Zählerstand als
    // „Rate" gelesen ergäbe einen absurden Ausreißer im Diagramm.
    if (!prev || prev.sourceId !== snap.sourceId || now <= prev.at) continue;

    const seconds = (now - prev.at) / 1000;
    const deltaBytes = Math.max(0, snap.bytes - prev.bytes);
    const deltaPackets = Math.max(0, snap.packets - prev.packets);
    const deltaLost = Math.max(0, snap.lost - prev.lost);
    // Verlustquote gegen die ERWARTETEN Pakete (angekommene + verlorene) —
    // gegen die angekommenen gerechnet wäre sie bei hohem Verlust zu klein.
    const expected = deltaPackets + deltaLost;

    e.samples.push({
      at: now,
      kbps: Math.round((deltaBytes * 8) / seconds / 1000),
      lossPercent: expected > 0 ? Number(((deltaLost / expected) * 100).toFixed(3)) : 0,
      jitterMs: Number(snap.jitterMs.toFixed(1)),
      viewers: snap.viewers,
    });
    if (e.samples.length > MAX_SAMPLES) e.samples.splice(0, e.samples.length - MAX_SAMPLES);
  }
}

/**
 * Was am Ingest gerade nicht stimmt. Bewusst serverseitig abgeleitet: Die
 * Schwellen gehören zur Messung, nicht ins Diagramm — und die Erklärung, was
 * eine Zahl bedeutet, soll überall dieselbe sein.
 */
function deriveWarnings(
  path: MediaMtxPath | null,
  recent: LiveIngestSample[],
  hasVideoDimensions: boolean,
): LiveIngestWarning[] {
  const warnings: LiveIngestWarning[] = [];
  if (!path) return warnings;

  const avgLoss = recent.length
    ? recent.reduce((sum, s) => sum + s.lossPercent, 0) / recent.length
    : 0;
  if (avgLoss >= LOSS_CRITICAL_PERCENT) warnings.push('packet-loss-critical');
  else if (avgLoss >= LOSS_WARN_PERCENT) warnings.push('packet-loss');

  const avgJitter = recent.length
    ? recent.reduce((sum, s) => sum + s.jitterMs, 0) / recent.length
    : 0;
  if (avgJitter >= JITTER_WARN_MS) warnings.push('jitter');

  // Erst urteilen, wenn genug Messpunkte da sind: In den ersten Sekunden eines
  // Streams kennt MediaMTX die Spuren noch nicht vollständig — eine Warnung
  // wäre dort ein Fehlalarm bei jedem Streamstart.
  if (recent.length < 3) return warnings;

  const codecs = pathCodecs(path);
  const hasVideo = codecs.some((c) => !/opus|aac|mpeg-4 audio|pcm|ac-3|vorbis/i.test(c));
  if (!hasVideo) warnings.push('no-video');
  // Kein Sequence-Header ⇒ MediaMTX kann den Bitstrom nicht auslesen. Das ist
  // KEIN Netzwerkproblem: Der Encoder liefert etwas, das die Paketierung nicht
  // korrekt zusammensetzt. Symptom beim Zuschauer ist dasselbe (kein Bild),
  // die Abhilfe eine völlig andere (anderer Encoder statt bessere Leitung).
  else if (!hasVideoDimensions) warnings.push('bitstream-unreadable');

  return warnings;
}

/** Aktueller Zustand + Verlauf für das Studio-Dashboard. */
export async function getLiveIngestHealth(
  channelId: string,
  handle: string,
): Promise<LiveIngestHealth> {
  await sampleLiveHealth(new Map([[channelId, handle]]));

  const e = entry(channelId);
  const paths = await listActivePaths();
  const path = paths?.find((p) => p.name === handle && pathReady(p)) ?? null;

  const dims = path ? pathVideoDimensions(path) : null;
  const sessions =
    path && pathIngestProtocol(path) === 'webrtc' ? await listWebrtcSessions() : null;
  const publisher = sessions?.find((s) => s.path === handle && s.state === 'publish') ?? null;

  // Die letzten ~2 Minuten für die Bewertung — ein einzelner Ausreißer soll
  // keine Warnung auslösen, eine dauerhafte Störung aber sofort.
  const recent = e.samples.slice(-8);
  const latest = e.samples.at(-1) ?? null;

  return {
    online: path !== null,
    protocol: path ? pathIngestProtocol(path) : null,
    encoder: publisher?.userAgent ?? '',
    codecs: path ? pathCodecs(path) : [],
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    kbps: latest?.kbps ?? 0,
    lossPercent: latest?.lossPercent ?? 0,
    jitterMs: latest?.jitterMs ?? 0,
    viewers: path ? await countViewers(handle) : 0,
    samples: e.samples,
    warnings: deriveWarnings(path, recent, dims !== null),
  };
}
