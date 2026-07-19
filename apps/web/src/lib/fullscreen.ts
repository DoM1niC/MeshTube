// Vollbild browserübergreifend: Safari < 16.4 kennt nur die webkit-präfixierte
// Element-Fullscreen-API, iPhone-Safari GAR keine — dort bleibt nur das native
// Video-Vollbild (video.webkitEnterFullscreen). Dieser Helfer bündelt die
// Sonderfälle, statt sie an jeder Aufrufstelle zu wiederholen.

type FsElement = HTMLElement & { webkitRequestFullscreen?: () => void };
type FsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type FsVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/** Wie das Vollbild zustande kam: echtes Element-Vollbild oder natives Video-Vollbild (iPhone). */
export type FullscreenMode = 'element' | 'video';

/** Aktuelles Vollbild-Element (unpräfixiert oder webkit-präfixiert). */
export function fullscreenElement(): Element | null {
  return document.fullscreenElement ?? (document as FsDocument).webkitFullscreenElement ?? null;
}

/**
 * Element-Vollbild anfordern; ohne Element-API (iPhone-Safari) Rückfall auf das
 * native Video-Vollbild des übergebenen <video>. Muss aus einer Nutzer-Geste
 * heraus aufgerufen werden. Liefert den genutzten Modus oder null.
 */
export function requestFullscreen(
  el: HTMLElement,
  fallbackVideo?: HTMLVideoElement | null,
): FullscreenMode | null {
  const target = el as FsElement;
  if (typeof target.requestFullscreen === 'function') {
    void target.requestFullscreen().catch(() => {});
    return 'element';
  }
  if (typeof target.webkitRequestFullscreen === 'function') {
    target.webkitRequestFullscreen();
    return 'element';
  }
  const video = fallbackVideo as FsVideo | null | undefined;
  if (video && typeof video.webkitEnterFullscreen === 'function') {
    try {
      video.webkitEnterFullscreen();
      return 'video';
    } catch {
      return null; // z. B. InvalidStateError, wenn noch keine Videodaten geladen sind
    }
  }
  return null;
}

/** Element-Vollbild verlassen (unpräfixiert oder webkit-präfixiert). */
export function exitFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else (document as FsDocument).webkitExitFullscreen?.();
}

/**
 * fullscreenchange in beiden Schreibweisen abonnieren; gibt das Aufräumen zurück.
 * Achtung: Modernes Safari feuert BEIDE Events — Handler müssen idempotent sein.
 */
export function onFullscreenChange(target: EventTarget, handler: () => void): () => void {
  target.addEventListener('fullscreenchange', handler);
  target.addEventListener('webkitfullscreenchange', handler);
  return () => {
    target.removeEventListener('fullscreenchange', handler);
    target.removeEventListener('webkitfullscreenchange', handler);
  };
}
