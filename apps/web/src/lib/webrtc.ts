// Minimale WHIP/WHEP-Clients (WebRTC-HTTP Ingest/Egress) für MediaMTX.
// WHEP = Wiedergabe (recvonly), WHIP = Publishing (Kamera/Screen). Non-Trickle:
// wir warten aufs ICE-Gathering und posten dann das komplette SDP-Offer.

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

async function exchangeSdp(url: string, offerSdp: string, token?: string): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/sdp' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: offerSdp });
  if (!res.ok) throw new Error(`WebRTC-Handshake fehlgeschlagen (${res.status})`);
  return res.text();
}

/**
 * WHEP-Wiedergabe: verbindet einen MediaMTX-Stream mit einem <video>-Element.
 * Gibt die PeerConnection (für getStats) + eine Aufräumfunktion zurück.
 * `onFailed` feuert bei echtem Verbindungsabbruch ('failed'/'closed') — und
 * bei 'disconnected', das sich nicht binnen Frist erholt: iOS-Safari bleibt
 * nach einem Hintergrund-Aufenthalt oft dauerhaft dort hängen (MediaMTX hat
 * die Session serverseitig abgeräumt), ohne je 'failed' zu melden.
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
  let closed = false;
  let discTimer: ReturnType<typeof setTimeout> | null = null;
  const clearDiscTimer = () => {
    if (discTimer) clearTimeout(discTimer);
    discTimer = null;
  };
  pc.addEventListener('connectionstatechange', () => {
    if (closed) return;
    if (pc.connectionState === 'connected') {
      clearDiscTimer();
      opts.onConnected?.();
    } else if (pc.connectionState === 'disconnected') {
      // ICE darf sich kurz erholen; danach als Abbruch werten
      clearDiscTimer();
      discTimer = setTimeout(() => {
        if (!closed && pc.connectionState !== 'connected') opts.onFailed?.();
      }, 7000);
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      clearDiscTimer();
      opts.onFailed?.();
    }
  });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await iceGatheringComplete(pc);
  const answer = await exchangeSdp(
    resolveUrl(url),
    pc.localDescription!.sdp,
    opts.token ?? undefined,
  );
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });

  return {
    pc,
    close: () => {
      closed = true;
      clearDiscTimer();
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

/**
 * WHIP-Publishing: sendet einen lokalen MediaStream (Kamera/Screen) an MediaMTX.
 * Auth per kurzlebigem Bearer-Ticket. Gibt die PeerConnection zurück (für
 * getStats + Schließen).
 */
export async function whipPublish(
  url: string,
  stream: MediaStream,
  token: string,
): Promise<RTCPeerConnection> {
  const pc = new RTCPeerConnection();
  for (const track of stream.getTracks()) pc.addTrack(track, stream);
  preferH264(pc);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await iceGatheringComplete(pc);
  const answer = await exchangeSdp(url, pc.localDescription!.sdp, token);
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  return pc;
}
