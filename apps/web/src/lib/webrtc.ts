// Minimale WHIP/WHEP-Clients (WebRTC-HTTP Ingest/Egress) für MediaMTX.
// WHEP = Wiedergabe (recvonly), WHIP = Publishing (Kamera/Screen). Non-Trickle:
// wir warten aufs ICE-Gathering und posten dann das komplette SDP-Offer.

import { resolveUrl } from '$lib/api';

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
 * `onFailed` feuert nur bei echtem Verbindungsabbruch ('failed'/'closed'), NICHT
 * bei transientem 'disconnected' (ICE kann sich erholen).
 */
export async function whepPlay(
  url: string,
  video: HTMLVideoElement,
  opts: { onConnected?: () => void; onFailed?: () => void } = {},
): Promise<{ pc: RTCPeerConnection; close: () => void }> {
  const pc = new RTCPeerConnection();
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });

  const stream = new MediaStream();
  pc.ontrack = (event) => {
    stream.addTrack(event.track);
    video.srcObject = stream;
  };
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'connected') opts.onConnected?.();
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') opts.onFailed?.();
  });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await iceGatheringComplete(pc);
  const answer = await exchangeSdp(resolveUrl(url), pc.localDescription!.sdp);
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });

  return {
    pc,
    close: () => {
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

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await iceGatheringComplete(pc);
  const answer = await exchangeSdp(url, pc.localDescription!.sdp, token);
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  return pc;
}
