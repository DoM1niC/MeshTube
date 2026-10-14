// Globaler In-App-Miniplayer: Übernimmt beim Wegnavigieren das laufende
// <video>-Element der Watch-Seite (samt hls.js-Instanz) und zeigt es als
// schwebenden Mini-Player unten rechts weiter — reines DOM, funktioniert damit
// zuverlässig in jedem Browser UND in der Android-App (im Gegensatz zum nativen
// PiP-Fenster, das Chromium bei SPA-DOM-Umbauten schließt). Klick aufs Bild
// führt zurück zur Watch-Seite, die die Position nahtlos übernimmt (miniAdopt).
import { apiFetch } from '#lib/api.ts';

interface Held {
  videoEl: HTMLVideoElement;
  videoId: string;
  trackProgress: boolean;
  cleanup: () => void; // z. B. hls.destroy()
  onPlayPause: () => void;
  onEnded: () => void;
}

// Reaktiver UI-Zustand — MiniPlayer.svelte rendert daraus.
//
// `href` ist die Seite, VON DER das Video übernommen wurde, und nicht aus der
// Video-ID zusammengebaut: Föderierte Videos liegen unter /remote/<id>, lokale
// unter /watch/<id>, und der Miniplayer kennt den Unterschied nicht. Vorher
// zeigte er immer auf /watch/ — bei einem föderierten Video landete der Klick
// deshalb auf der lokalen Watch-Route, die die ID nicht kennt, und meldete
// „Video ist privat, wurde entfernt …", obwohl es einwandfrei lief. Mit der
// tatsächlichen Herkunftsseite stimmt das Ziel auch für künftige Player-Seiten.
export const mini = $state({ active: false, title: '', videoId: '', href: '', playing: false });

let held: Held | null = null;

// Beim Wegnavigieren (beforeNavigate im Player) aufrufen. true = das Video lebt
// im Miniplayer weiter; der Aufrufer darf hls dann NICHT selbst zerstören.
export function miniTakeOver(opts: {
  videoEl: HTMLVideoElement;
  videoId: string;
  /** Seite, von der das Video stammt — Ziel des Klicks auf den Miniplayer. */
  href: string;
  title: string;
  trackProgress: boolean;
  cleanup: () => void;
}): boolean {
  if (typeof document === 'undefined') return false;
  miniClose(); // es läuft immer höchstens EIN Miniplayer
  const { videoEl } = opts;
  const onPlayPause = () => (mini.playing = !videoEl.paused);
  const onEnded = () => miniClose();
  videoEl.addEventListener('play', onPlayPause);
  videoEl.addEventListener('pause', onPlayPause);
  videoEl.addEventListener('ended', onEnded);
  held = {
    videoEl,
    videoId: opts.videoId,
    trackProgress: opts.trackProgress,
    cleanup: opts.cleanup,
    onPlayPause,
    onEnded,
  };
  mini.title = opts.title;
  mini.videoId = opts.videoId;
  mini.href = opts.href;
  mini.playing = !videoEl.paused;
  mini.active = true;
  return true;
}

// MiniPlayer.svelte hängt das gehaltene Video in seinen Slot ein, sobald die
// Hülle gerendert ist. Das Element überlebt die Zwischenzeit auch detached —
// wir halten die Referenz, hls bleibt angehängt, die Wiedergabe läuft weiter.
export function miniMount(slot: HTMLElement): void {
  const v = held?.videoEl;
  if (!v || v.parentElement === slot) return;
  const mover = slot as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void };
  if (typeof mover.moveBefore === 'function' && v.isConnected) {
    try {
      mover.moveBefore(v, null); // nahtlos (kein Frame-Reset), wo verfügbar
    } catch {
      slot.appendChild(v);
    }
  } else {
    slot.appendChild(v);
  }
  // Player-Styling durch Mini-Format ersetzen
  v.className = 'h-full w-full object-contain';
  v.removeAttribute('style');
  void v.play().catch(() => {
    /* Autoplay-Policy → bleibt pausiert, Button zeigt Play */
  });
}

export function miniToggle(): void {
  const v = held?.videoEl;
  if (!v) return;
  if (v.paused) void v.play().catch(() => {});
  else v.pause();
}

// Rückkehr auf eine Watch-Seite: Läuft dort DASSELBE Video, liefert die
// Position (nahtloses Weiterschauen); jedes gemountete Watch-Video beendet den
// Miniplayer (nie zwei Tonquellen gleichzeitig).
export function miniAdopt(videoId: string | null): number | null {
  if (!held) return null;
  const match = videoId !== null && held.videoId === videoId;
  const pos = held.videoEl.currentTime;
  miniClose();
  return match && Number.isFinite(pos) && pos > 0 ? pos : null;
}

export function miniClose(): void {
  if (!held) return;
  const h = held;
  held = null;
  mini.active = false;
  mini.playing = false;
  mini.href = '';
  h.videoEl.removeEventListener('play', h.onPlayPause);
  h.videoEl.removeEventListener('pause', h.onPlayPause);
  h.videoEl.removeEventListener('ended', h.onEnded);
  // Letzten Wiedergabestand sichern (Weiterschauen-Feed bleibt korrekt)
  if (h.trackProgress) {
    const position = Math.floor(h.videoEl.currentTime);
    const dur =
      Number.isFinite(h.videoEl.duration) && h.videoEl.duration > 0
        ? Math.floor(h.videoEl.duration)
        : null;
    if (position > 0) {
      void apiFetch(`/api/v1/videos/${h.videoId}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position, duration: dur }),
        keepalive: true,
      }).catch(() => {});
    }
  }
  h.videoEl.pause();
  h.cleanup();
  h.videoEl.removeAttribute('src');
  try {
    h.videoEl.load();
  } catch {
    /* Element wird gleich entsorgt */
  }
  h.videoEl.remove();
}

// Hält der Miniplayer gerade dieses Element? (Guard für den Player-Teardown)
export function miniHolds(videoEl: HTMLVideoElement | undefined): boolean {
  return !!videoEl && held?.videoEl === videoEl;
}
