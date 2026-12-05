/**
 * Zuschauerzahl eines Livestreams.
 *
 * Naiv wäre `path.readers.length` aus der Control-API — und genau das war zu
 * hoch. Dort steht ALLES drin, was den Pfad mitliest:
 *
 *  - unsere EIGENEN ffmpeg-Zugriffe (Live-Standbild, Auflösungs-Probe). Die
 *    kommen als HLS-Session mit User-Agent `Lavf/…` an und sind keine Zuschauer.
 *  - HLS-Sessions, die niemand mehr abruft: MediaMTX räumt sie erst nach 30 s
 *    ohne Anfrage ab. Ein Player, der nach einem Fehler die Playlist neu lädt,
 *    hat so kurz ZWEI Sessions.
 *  - jede WHEP-Session einzeln — also auch die eines Zuschauers, dessen Player
 *    gerade neu verbindet.
 *
 * Deshalb wird hier gezählt, statt zu summieren: WHEP- und MoQ-Sessions im
 * Lesezustand plus echte HLS-Zuschauer, letztere nach Client-IP zusammengefasst
 * (bei HLS trägt `remoteAddr` die echte Adresse; der kurze Doppelgänger nach
 * einem Neuladen bleibt so EIN Zuschauer). MoQ läuft direkt zu MediaMTX (nicht
 * über den Reverse-Proxy) und zählt wie WHEP je Session.
 *
 * Bei WebRTC ist eine IP-Zusammenfassung NICHT möglich: Die WHEP-Anfragen
 * laufen über den Reverse-Proxy, `remoteAddr` ist dessen Adresse für alle
 * gleich. Dort zählt daher die Session — was passt, weil eine WHEP-Session
 * genau einem Player entspricht.
 */

import {
  getPath,
  listHlsSessions,
  listMoqSessions,
  listWebrtcSessions,
  type MediaMtxHlsSession,
} from '../lib/mediamtx.js';

/**
 * Kurzer gemeinsamer Cache. Die Zuschauerzahl hängt an JEDER Antwort der
 * Live-Seite, und jeder Zuschauer pollt sie alle 5 s — ohne Cache wären das
 * zwei Control-API-Aufrufe pro Poll und Zuschauer. Zwei Sekunden sind kurz
 * genug, dass niemand eine veraltete Zahl bemerkt.
 */
const CACHE_MS = 2000;

interface Snapshot {
  at: number;
  byPath: Map<string, number>;
}

let cache: Snapshot | null = null;
let inFlight: Promise<Snapshot> | null = null;

/** Unsere eigenen ffmpeg/ffprobe-Zugriffe (Standbild, Probe) — keine Zuschauer. */
function isOwnTooling(session: MediaMtxHlsSession): boolean {
  const ua = session.userAgent ?? '';
  return /^Lavf\//i.test(ua) || /ffmpeg|ffprobe/i.test(ua);
}

/** „1.2.3.4:5678" → „1.2.3.4"; IPv6 in Klammern bleibt korrekt. */
function ipOf(remoteAddr: string | undefined): string | null {
  if (!remoteAddr) return null;
  const v6 = /^\[(.+)\]:\d+$/.exec(remoteAddr);
  if (v6?.[1]) return v6[1];
  const idx = remoteAddr.lastIndexOf(':');
  return idx > 0 ? remoteAddr.slice(0, idx) : remoteAddr;
}

async function collect(): Promise<Snapshot> {
  const [webrtc, hls, moq] = await Promise.all([
    listWebrtcSessions(),
    listHlsSessions(),
    listMoqSessions(),
  ]);
  // ALLE Listen weg = keine Auskunft, nicht „null Zuschauer". Ohne diesen
  // Unterschied sähe eine kurz nicht erreichbare Control-API aus wie ein leerer
  // Stream, und der Fallback unten käme nie zum Zug. (MoQ allein fehlt bei
  // älteren MediaMTX-Versionen ohne MoQ-API — das ist kein Ausfall.)
  if (webrtc === null && hls === null) throw new Error('Control-API liefert keine Sessions');
  const byPath = new Map<string, number>();

  // WHEP und MoQ: jede lesende Session ist ein Player.
  for (const s of [...(webrtc ?? []), ...(moq ?? [])]) {
    if (s.state !== 'read' || !s.path) continue;
    byPath.set(s.path, (byPath.get(s.path) ?? 0) + 1);
  }

  // HLS: eigene Werkzeuge raus, Rest nach IP zusammenfassen.
  const hlsIps = new Map<string, Set<string>>();
  for (const s of hls ?? []) {
    if (!s.path || isOwnTooling(s)) continue;
    const ip = ipOf(s.remoteAddr);
    if (!ip) continue;
    let set = hlsIps.get(s.path);
    if (!set) {
      set = new Set();
      hlsIps.set(s.path, set);
    }
    set.add(ip);
  }
  for (const [path, ips] of hlsIps) {
    byPath.set(path, (byPath.get(path) ?? 0) + ips.size);
  }

  return { at: Date.now(), byPath };
}

async function snapshot(): Promise<Snapshot | null> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache;
  // Parallele Anfragen teilen sich einen Abruf — sonst schlagen bei einem
  // beliebten Stream alle gleichzeitig auf die Control-API durch.
  inFlight ??= collect()
    .then((snap) => {
      cache = snap;
      return snap;
    })
    .finally(() => {
      inFlight = null;
    });
  try {
    return await inFlight;
  } catch {
    return null;
  }
}

/**
 * Zuschauer eines Pfads. Liefern die Session-Listen nichts (ältere
 * MediaMTX-Version, Control-API kurz weg), fällt es auf die Zahl aller
 * Leser zurück (`readerCount`, ältere Versionen `readers.length`) — eine zu
 * hohe Zahl ist besser als gar keine.
 */
export async function countViewers(path: string): Promise<number> {
  const snap = await snapshot();
  if (snap) return snap.byPath.get(path) ?? 0;
  const fallback = await getPath(path);
  return fallback?.readerCount ?? fallback?.readers?.length ?? 0;
}
