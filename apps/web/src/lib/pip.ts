// Globales Bild-in-Bild (PiP), das Seitenwechsel überlebt: Beim Unmount des
// Players wird das <video>-Element NICHT zerstört, wenn es gerade im PiP-Modus
// läuft, sondern (samt laufender hls.js-Instanz) in einen unsichtbaren Container
// an <body> verschoben — in Chromium bleibt das PiP-Fenster dabei bestehen und
// spielt weiter. Aufgeräumt wird, sobald der Nutzer das PiP-Fenster schließt
// oder ein anderes Video startet; kehrt man zur Watch-Seite DESSELBEN Videos
// zurück, übernimmt der neue Player die Position (pipAdopt).
import { apiFetch } from '$lib/api';

interface KeepAlive {
  videoEl: HTMLVideoElement;
  resumeKey: string | null;
  trackProgress: boolean;
  cleanup: () => void; // z. B. hls.destroy()
  holder: HTMLDivElement;
  onLeave: () => void;
}

let keep: KeepAlive | null = null;

// Beim Player-Unmount aufrufen. true = das Video lebt global weiter (der
// Aufrufer darf hls dann NICHT selbst zerstören — Ownership wandert hierher).
export function pipKeepAlive(
  videoEl: HTMLVideoElement,
  resumeKey: string | null,
  trackProgress: boolean,
  cleanup: () => void,
): boolean {
  if (typeof document === 'undefined') return false;
  if (document.pictureInPictureElement !== videoEl) return false;
  releaseKeepAlive(); // es schwebt immer höchstens EIN Video
  const holder = document.createElement('div');
  holder.setAttribute('aria-hidden', 'true');
  holder.style.cssText =
    'position:fixed;bottom:0;right:0;width:0;height:0;overflow:hidden;pointer-events:none;';
  // Verschieben statt zerstören: Chromium hält das PiP-Fenster beim DOM-Move offen
  holder.appendChild(videoEl);
  document.body.appendChild(holder);
  const onLeave = () => releaseKeepAlive();
  videoEl.addEventListener('leavepictureinpicture', onLeave);
  keep = { videoEl, resumeKey, trackProgress, cleanup, holder, onLeave };
  return true;
}

// Beim Player-Mount aufrufen: Räumt ein evtl. schwebendes PiP-Video auf.
// Gleicher resumeKey (Rückkehr zum selben Video) ⇒ liefert die Position,
// damit der neue Player nahtlos dort weitermacht; sonst null.
export function pipAdopt(resumeKey: string | null): number | null {
  if (!keep) return null;
  const match = resumeKey !== null && keep.resumeKey === resumeKey;
  const pos = keep.videoEl.currentTime;
  if (document.pictureInPictureElement === keep.videoEl) {
    void document.exitPictureInPicture().catch(() => {});
  }
  releaseKeepAlive();
  return match && Number.isFinite(pos) && pos > 0 ? pos : null;
}

function releaseKeepAlive(): void {
  if (!keep) return;
  const k = keep;
  keep = null;
  k.videoEl.removeEventListener('leavepictureinpicture', k.onLeave);
  // Letzten Wiedergabestand sichern (sitzungsübergreifendes Weiterschauen)
  if (k.trackProgress && k.resumeKey) {
    const position = Math.floor(k.videoEl.currentTime);
    const dur =
      Number.isFinite(k.videoEl.duration) && k.videoEl.duration > 0
        ? Math.floor(k.videoEl.duration)
        : null;
    if (position > 0) {
      void apiFetch(`/api/v1/videos/${k.resumeKey}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position, duration: dur }),
        keepalive: true,
      }).catch(() => {});
    }
  }
  k.videoEl.pause();
  k.cleanup();
  k.videoEl.removeAttribute('src');
  try {
    k.videoEl.load();
  } catch {
    /* egal — Element wird gleich entfernt */
  }
  k.holder.remove();
}
