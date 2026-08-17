// Typen für den vendorten MoQ-Reader (reader.js) — die Implementierung ist
// bewusst unangetastetes MediaMTX-JavaScript (@ts-nocheck).
export interface MoQReaderConf {
  /** URL des Zertifikats-Fingerprints (nur für selbstsignierte Certs relevant) */
  fingerprintUrl: string;
  /** WebTransport-URL (<base>/<handle>/moq) */
  url: string;
  user?: string;
  pass?: string;
  /** Wiedergabe-Ticket; wird als Bearer-Token an MediaMTX gereicht */
  token?: string;
  /** Container, in den der Reader sein Canvas hängt */
  videoElement: HTMLElement;
  onError?: (err: string) => void;
  onSubscribed?: (hasAudio: boolean) => void;
  onAudioMuted?: (muted: boolean) => void;
}

export default class MediaMTXMoQReader {
  constructor(conf: MoQReaderConf);
  /** Audio fortsetzen (Autoplay-Richtlinie: erst nach Nutzer-Geste möglich) */
  unmute(): void;
  /** Audio stummschalten (Video läuft weiter) */
  mute(): void;
  /** Lautstärke 0..1 */
  setVolume(v: number): void;
  /** Kompletter Teardown — Instanz ist danach unbrauchbar */
  close(): void;
}
