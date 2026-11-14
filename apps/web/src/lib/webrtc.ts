// Minimale WHIP/WHEP-Clients (WebRTC-HTTP Ingest/Egress) für MediaMTX.
// WHEP = Wiedergabe (recvonly), WHIP = Publishing (Kamera/Screen). Non-Trickle:
// wir warten aufs ICE-Gathering und posten dann das komplette SDP-Offer.
//
// ICE-Restart (RFC 9725 §4.4): Reißt der Netzweg ab (WLAN → Mobilfunk, VPN an,
// Router-Neustart), muss die Sitzung nicht neu aufgebaut werden. Der Client
// erzeugt neue ICE-Zugangsdaten und schickt sie per PATCH an die Sitzungs-URL
// (`Location` der POST-Antwort); MediaMTX antwortet mit seinen neuen Daten und
// Kandidaten. Gemessen gegen MediaMTX: Die Session bleibt dieselbe, die Daten
// fließen weiter, der Pfad geht nicht offline — beim Senden heißt das: kein
// Streamende, kein zweites VOD, Zuschauer bleiben verbunden. pion gibt eine
// Sitzung erst nach ~30 s ohne ICE auf; so lange ist ein Restart möglich.

import { resolveUrl } from '#lib/api.ts';

// Wartet, bis alle ICE-Kandidaten gesammelt sind (oder nach Timeout weiter).
function iceGatheringComplete(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, timeoutMs);
  });
}

/**
 * Der Medienserver hat das Angebot abgelehnt. Der Status sagt, WARUM (401/403:
 * Ticket bzw. Berechtigung, 400: Codec/SDP, 404: Pfad) — die Oberfläche zeigt
 * ihn, statt alles als „Verbindung fehlgeschlagen" zu melden.
 */
export class WebRtcHandshakeError extends Error {
  constructor(readonly status: number) {
    super(`WHIP/WHEP: HTTP ${status}`);
    this.name = 'WebRtcHandshakeError';
  }
}

async function exchangeSdp(
  url: string,
  offerSdp: string,
  token?: string,
): Promise<{ answer: string; sessionUrl: string | null }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/sdp' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: offerSdp });
  if (!res.ok) throw new WebRtcHandshakeError(res.status);
  // Relativ zur WHIP/WHEP-URL (MediaMTX liefert „/<pfad>/whip/<uuid>")
  const location = res.headers.get('Location');
  const sessionUrl = location ? new URL(location, new URL(url, window.location.href)).href : null;
  return { answer: await res.text(), sessionUrl };
}

// ── ICE-Restart ──────────────────────────────────────────────────────────

/** SDP in m-Sektionen zerlegen (Index 0 = Sitzungsteil). */
function sdpSections(sdp: string): string[][] {
  return sdp
    .split(/\r?\n(?=m=)/)
    .map((section) => section.split(/\r?\n/).filter((line) => line.length > 0));
}

/** trickle-ice-sdpfrag mit neuen Zugangsdaten + Kandidaten aus der lokalen Beschreibung. */
function localIceFragment(sdp: string): string | null {
  const ufrag = /a=ice-ufrag:(\S+)/.exec(sdp)?.[1];
  const pwd = /a=ice-pwd:(\S+)/.exec(sdp)?.[1];
  if (!ufrag || !pwd) return null;
  const lines = [`a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`];
  for (const section of sdpSections(sdp).slice(1)) {
    const mid = section.find((l) => l.startsWith('a=mid:'));
    const candidates = section.filter((l) => l.startsWith('a=candidate:'));
    if (!mid || candidates.length === 0) continue;
    lines.push(section[0]!, mid, ...candidates, 'a=end-of-candidates');
  }
  return lines.join('\r\n') + '\r\n';
}

/**
 * Die bisherige Answer mit den Daten aus dem Antwort-Fragment fortschreiben:
 * neue ufrag/pwd überall, alte Kandidaten raus, neue je mid hinein.
 */
function patchedAnswer(previous: string, fragment: string): string | null {
  const ufrag = /a=ice-ufrag:(\S+)/.exec(fragment)?.[1];
  const pwd = /a=ice-pwd:(\S+)/.exec(fragment)?.[1];
  if (!ufrag || !pwd) return null;
  const byMid = new Map<string, string[]>();
  let mid: string | null = null;
  for (const line of fragment.split(/\r?\n/)) {
    if (line.startsWith('a=mid:')) {
      mid = line.slice(6);
      byMid.set(mid, []);
    } else if (line.startsWith('a=candidate:') && mid !== null) {
      byMid.get(mid)!.push(line);
    }
  }
  const sections = sdpSections(previous).map((section, index) => {
    const lines = section
      .filter((l) => !l.startsWith('a=candidate:') && l !== 'a=end-of-candidates')
      .map((l) =>
        l.startsWith('a=ice-ufrag:')
          ? `a=ice-ufrag:${ufrag}`
          : l.startsWith('a=ice-pwd:')
            ? `a=ice-pwd:${pwd}`
            : l,
      );
    if (index === 0) return lines;
    const midLine = lines.find((l) => l.startsWith('a=mid:'));
    const candidates = midLine ? (byMid.get(midLine.slice(6)) ?? []) : [];
    if (midLine && candidates.length > 0) {
      lines.splice(lines.indexOf(midLine) + 1, 0, ...candidates, 'a=end-of-candidates');
    }
    return lines;
  });
  return sections.map((lines) => lines.join('\r\n')).join('\r\n') + '\r\n';
}

/**
 * ICE-Restart über die Sitzungs-URL. `true` = Sitzung lebt mit neuem Netzweg
 * weiter; `false` = Sitzung ist weg (404) oder der Restart scheiterte — dann
 * hilft nur ein kompletter Neuaufbau.
 */
async function restartIceSession(pc: RTCPeerConnection, sessionUrl: string): Promise<boolean> {
  if (pc.signalingState !== 'stable' || pc.connectionState === 'closed') return false;
  const previousAnswer = pc.currentRemoteDescription?.sdp;
  if (!previousAnswer) return false;
  try {
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
    await iceGatheringComplete(pc);
    const fragment = localIceFragment(pc.localDescription?.sdp ?? '');
    if (!fragment) return false;
    const res = await fetch(sessionUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/trickle-ice-sdpfrag', 'If-Match': '*' },
      body: fragment,
    });
    if (res.status !== 200) return false;
    const answer = patchedAnswer(previousAnswer, await res.text());
    if (!answer) return false;
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    return true;
  } catch {
    return false;
  }
}

/** Sitzung bei MediaMTX abmelden (sonst lebt sie dort bis zum ICE-Timeout weiter). */
function deleteSession(sessionUrl: string | null): void {
  if (!sessionUrl) return;
  void fetch(sessionUrl, { method: 'DELETE', keepalive: true }).catch(() => {});
}

/**
 * Bewacht eine Verbindung: Bei 'disconnected'/'failed' wird zuerst ein
 * ICE-Restart versucht, erst wenn der nicht trägt, gilt sie als verloren.
 * Zusätzlich bei einem Netzwechsel (`online`, Network Information API) sofort
 * — dann muss niemand die ~5 s abwarten, bis der Browser 'disconnected' meldet.
 */
function watchConnection(
  pc: RTCPeerConnection,
  getSessionUrl: () => string | null,
  handlers: { onConnected?: () => void; onRestarting?: () => void; onFailed?: () => void },
): () => void {
  let closed = false;
  let restarting = false;
  let failTimer: ReturnType<typeof setTimeout> | null = null;
  const clearFailTimer = () => {
    if (failTimer) clearTimeout(failTimer);
    failTimer = null;
  };
  const fail = () => {
    if (closed) return;
    clearFailTimer();
    handlers.onFailed?.();
  };

  const tryRestart = async () => {
    if (closed || restarting) return;
    const sessionUrl = getSessionUrl();
    if (!sessionUrl) {
      // Ohne Sitzungs-URL kein Restart: wie früher eine Frist, dann verloren
      if (!failTimer) failTimer = setTimeout(fail, 7000);
      return;
    }
    restarting = true;
    handlers.onRestarting?.();
    const ok = await restartIceSession(pc, sessionUrl);
    restarting = false;
    if (closed) return;
    if (!ok) {
      fail();
      return;
    }
    clearFailTimer();
    // Restart auf einer Leitung, die nie abgerissen war (Netzwechsel-Ereignis,
    // alter Weg trug noch): Der Zustand bleibt 'connected', ein
    // connectionstatechange kommt also nie — ohne diese Meldung bliebe
    // „wird wiederhergestellt" beim Aufrufer für immer stehen.
    if (pc.connectionState === 'connected') {
      handlers.onConnected?.();
      return;
    }
    // Neuer Netzweg muss binnen Frist tragen, sonst Neuaufbau
    failTimer = setTimeout(() => {
      if (!closed && pc.connectionState !== 'connected') fail();
    }, 10_000);
  };

  const onState = () => {
    if (closed) return;
    const state = pc.connectionState;
    if (state === 'connected') {
      clearFailTimer();
      handlers.onConnected?.();
    } else if (state === 'disconnected' || state === 'failed') {
      void tryRestart();
    } else if (state === 'closed') {
      fail();
    }
  };
  pc.addEventListener('connectionstatechange', onState);

  // Netzwechsel: sofort neu verhandeln, solange die Verbindung stand
  const onNetworkChange = () => {
    if (!closed && pc.connectionState !== 'new' && pc.connectionState !== 'connecting') {
      void tryRestart();
    }
  };
  // Network Information API: `change` feuert auch, wenn der Browser nur seine
  // Schätzung (downlink, rtt, effectiveType) anpasst — mobil alle paar Sekunden.
  // Ein Netzwechsel ist nur ein anderer `type` (wifi ↔ cellular …). Browser
  // ohne `type` (Desktop-Chromium) melden dort nichts Verwertbares; für sie
  // bleiben `online` und der Zustand der Verbindung selbst.
  const connection = (navigator as Navigator & { connection?: EventTarget & { type?: string } })
    .connection;
  let networkType = connection?.type;
  const onConnectionChange = () => {
    const type = connection?.type;
    if (type === networkType) return;
    networkType = type;
    // 'none' ist kein neuer Weg — den meldet `online`, sobald wieder einer da ist
    if (type && type !== 'none') onNetworkChange();
  };
  window.addEventListener('online', onNetworkChange);
  connection?.addEventListener('change', onConnectionChange);

  return () => {
    closed = true;
    clearFailTimer();
    pc.removeEventListener('connectionstatechange', onState);
    window.removeEventListener('online', onNetworkChange);
    connection?.removeEventListener('change', onConnectionChange);
  };
}

/**
 * WHEP-Wiedergabe: verbindet einen MediaMTX-Stream mit einem <video>-Element.
 * Gibt die PeerConnection (für getStats) + eine Aufräumfunktion zurück.
 * `onFailed` feuert erst, wenn auch ein ICE-Restart nicht hilft — oder die
 * Sitzung serverseitig weg ist (getrennt, Stream beendet). iOS-Safari bleibt
 * nach einem Hintergrund-Aufenthalt oft dauerhaft in 'disconnected' hängen; der
 * Restart läuft dann ins Leere (404) und meldet den Abbruch zuverlässig.
 */
export async function whepPlay(
  url: string,
  video: HTMLVideoElement,
  opts: {
    onConnected?: () => void;
    onFailed?: () => void;
    /**
     * Wiedergabe-Ticket für GESCHÜTZTE Streams. Geht als
     * `Authorization: Bearer …` an MediaMTX, das es an den Auth-Hook der
     * Instanz weiterreicht (siehe services/liveAccess.ts).
     */
    token?: string | null;
  } = {},
): Promise<{ pc: RTCPeerConnection; close: () => void }> {
  const pc = new RTCPeerConnection();
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });

  const stream = new MediaStream();
  pc.ontrack = (event) => {
    stream.addTrack(event.track);
    video.srcObject = stream;
  };

  // Nach close() dürfen keine Callbacks mehr feuern — sonst startet ein durch
  // pc.close() ausgelöstes Event einen Fallback parallel zum nächsten connect().
  let sessionUrl: string | null = null;
  const unwatch = watchConnection(pc, () => sessionUrl, {
    onConnected: opts.onConnected,
    onFailed: opts.onFailed,
  });

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await iceGatheringComplete(pc);
    const res = await exchangeSdp(
      resolveUrl(url),
      pc.localDescription!.sdp,
      opts.token ?? undefined,
    );
    sessionUrl = res.sessionUrl;
    await pc.setRemoteDescription({ type: 'answer', sdp: res.answer });
  } catch (err) {
    unwatch();
    // Scheitert erst die Answer, steht die Sitzung bei MediaMTX schon
    deleteSession(sessionUrl);
    pc.close();
    throw err;
  }

  return {
    pc,
    close: () => {
      unwatch();
      deleteSession(sessionUrl);
      try {
        pc.close();
      } catch {
        /* ignore */
      }
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    },
  };
}

// H.264 fürs Publishing bevorzugen: MediaMTX kann VP8/VP9 NICHT nach HLS
// ausspielen — mit VP8-Ingest bleiben HLS-Fallback der Zuschauer und das
// Live-Standbild (ffmpeg-Grab) schwarz/leer. Browser ohne H.264-Encoder
// behalten ihre Default-Reihenfolge (reines WebRTC funktioniert weiterhin).
function preferH264(pc: RTCPeerConnection): void {
  const caps = RTCRtpSender.getCapabilities?.('video');
  if (!caps) return;
  const h264 = caps.codecs.filter((c) => /h264/i.test(c.mimeType));
  if (h264.length === 0) return;
  const rest = caps.codecs.filter((c) => !/h264/i.test(c.mimeType));
  for (const t of pc.getTransceivers()) {
    if (t.sender.track?.kind !== 'video') continue;
    try {
      t.setCodecPreferences([...h264, ...rest]);
    } catch {
      /* ältere Browser ohne setCodecPreferences */
    }
  }
}

export interface WhipSession {
  pc: RTCPeerConnection;
  /** Sitzung abmelden (DELETE) und Verbindung schließen */
  close: () => void;
}

/**
 * WHIP-Publishing: sendet einen lokalen MediaStream (Kamera/Screen) an MediaMTX.
 * Auth per kurzlebigem Bearer-Ticket. Reißt der Netzweg ab, heilt ein
 * ICE-Restart die Sitzung (`onRestarting` → `onConnected`); erst wenn der nicht
 * trägt, kommt `onFailed` — dann braucht es ein neues Ticket und einen
 * kompletten Neuaufbau.
 */
export async function whipPublish(
  url: string,
  stream: MediaStream,
  token: string,
  handlers: { onConnected?: () => void; onRestarting?: () => void; onFailed?: () => void } = {},
): Promise<WhipSession> {
  const pc = new RTCPeerConnection();
  for (const track of stream.getTracks()) pc.addTrack(track, stream);
  preferH264(pc);

  let sessionUrl: string | null = null;
  const unwatch = watchConnection(pc, () => sessionUrl, handlers);
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await iceGatheringComplete(pc);
    const res = await exchangeSdp(url, pc.localDescription!.sdp, token);
    sessionUrl = res.sessionUrl;
    await pc.setRemoteDescription({ type: 'answer', sdp: res.answer });
  } catch (err) {
    unwatch();
    // Scheitert erst die Answer, steht die Sitzung bei MediaMTX schon
    deleteSession(sessionUrl);
    pc.close();
    throw err;
  }
  return {
    pc,
    close: () => {
      unwatch();
      deleteSession(sessionUrl);
      try {
        pc.close();
      } catch {
        /* ignore */
      }
    },
  };
}
