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

// moveBefore (Chromium 133+): verschiebt Knoten ATOMAR — ohne Remove-Schritt,
// dadurch bleibt das PiP-Fenster offen (appendChild = remove+insert schließt es).
interface MovableParent {
  moveBefore?: (node: Node, referenceNode: Node | null) => void;
}

// Beim Player-Unmount aufrufen. true = das Video lebt global weiter (der
// Aufrufer darf hls dann NICHT selbst zerstören — Ownership wandert hierher).
export function pipKeepAlive(
  videoEl: HTMLVideoElement,
  resumeKey: string | null,
  trackProgress: boolean,
  cleanup: () => void,
): boolean {
  if (typeof document === 'undefined') return false;
  // Bereits im Keepalive (z. B. beforeNavigate hat schon übernommen, danach ruft
  // der Unmount-Cleanup erneut) → nichts tun, aber Ownership bestätigen.
  if (keep?.videoEl === videoEl) return true;
  if (document.pictureInPictureElement !== videoEl) return false;
  releaseKeepAlive(); // es schwebt immer höchstens EIN Video
  const holder = document.createElement('div');
  holder.setAttribute('aria-hidden', 'true');
  holder.style.cssText =
    'position:fixed;bottom:0;right:0;width:0;height:0;overflow:hidden;pointer-events:none;';
  // holder ZUERST einhängen (leer), damit der Video-Move connected→connected ist
  document.body.appendChild(holder);
  const mover = holder as HTMLDivElement & MovableParent;
  if (typeof mover.moveBefore === 'function') {
    try {
      mover.moveBefore(videoEl, null); // atomar → PiP-Fenster bleibt offen
    } catch {
      holder.appendChild(videoEl); // Fallback (schließt PiP, Retry unten)
    }
  } else {
    holder.appendChild(videoEl);
  }
  const onLeave = () => releaseKeepAlive();
  keep = { videoEl, resumeKey, trackProgress, cleanup, holder, onLeave };
  if (document.pictureInPictureElement === videoEl) {
    // PiP hat den Move überlebt (moveBefore) → Aufräumen beim Fenster-Schließen
    videoEl.addEventListener('leavepictureinpicture', onLeave);
  } else {
    // Älterer Browser ohne moveBefore: der Move hat das PiP-Fenster geschlossen →
    // sofort neu anfordern (die Navigations-Geste ist meist noch „frisch").
    // Scheitert auch das, sauber beenden — sonst bliebe ein unsichtbares
    // Audio-Geister-Video zurück.
    videoEl
      .requestPictureInPicture()
      .then(() => videoEl.addEventListener('leavepictureinpicture', onLeave))
      .catch(() => releaseKeepAlive());
  }
  // Sicherheits-Wächter: Sollte kurz darauf KEIN PiP-Fenster (mehr) aktiv sein
  // — Browser hat es beim Verschieben doch geschlossen, Retry hängt o. Ä. —,
  // wird aufgeräumt. Es darf nie ein unsichtbares Video weiterspielen.
  setTimeout(() => {
    if (keep?.videoEl === videoEl && document.pictureInPictureElement !== videoEl) {
      releaseKeepAlive();
    }
  }, 2000);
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
