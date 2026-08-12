// iOS-/iPadOS-Safari erkennen. iPadOS meldet sich seit iPadOS 13 als „Macintosh",
// daher der Touch-Check. Relevant für HLS: dort ist natives HLS (über das
// <video>-Element) zuverlässiger als hls.js über ManagedMediaSource.
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iP(hone|od|ad)/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  );
}

// Android-Gerät (Web-Browser). ACHTUNG: In der Capacitor-App ist der UA ebenfalls
// „Android" — wer nur echte Web-Besucher meint, muss zusätzlich isApp() (aus
// $lib/api) ausschließen (siehe $lib/appDownload).
export function isAndroid(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent);
}

let insetsStabilized = false;

/**
 * iOS-Safari ändert `env(safe-area-inset-bottom)` beim Scrollen: Wischt man nach
 * unten, blendet sich die Browser-Toolbar aus und der Inset springt (0 ↔ ~34 px).
 * Alles, was an `--mt-safe-bottom` hängt — die fixe BottomNav-Höhe und das
 * Scroll-Padding von <main> —, springt dadurch beim Scrollen bzw. hinterlässt
 * eine Lücke.
 *
 * Fix: Auf iOS-Safari (Web) `--mt-safe-bottom` statisch auf 0 setzen. Safaris
 * eigene Bodenleiste deckt den Home-Indicator ohnehin ab, sodass hier kein
 * eigener Inset nötig ist — die BottomNav bleibt so eine stabile, nicht
 * springende Leiste ohne Lücke. Nur im Browser auf iOS; auf Android/App sind
 * die Insets stabil (No-op).
 */
export function stabilizeSafeInsets(): void {
  if (insetsStabilized || typeof document === 'undefined' || !isIOS()) return;
  insetsStabilized = true;
  document.documentElement.style.setProperty('--mt-safe-bottom', '0px');
}

/**
 * Svelte-Action gegen iOS-Scroll-Chaining: Wischt man in einem scrollbaren
 * Container am oberen/unteren Rand weiter, „läuft" der Scroll sonst auf die
 * Seite dahinter über (`overscroll-behavior: contain` greift auf iOS-Safari
 * nicht zuverlässig). Diese Action unterbindet genau die Grenz-Wischer.
 */
export function lockScrollChain(node: HTMLElement) {
  let startY = 0;
  const onStart = (e: TouchEvent) => {
    startY = e.touches[0]?.clientY ?? 0;
  };
  const onMove = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    const dy = (e.touches[0]?.clientY ?? 0) - startY; // >0 = nach unten gewischt
    const atTop = node.scrollTop <= 0;
    const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
    // Am oberen Rand weiter nach unten ODER am unteren Rand weiter nach oben
    // wischen würde die Seite scrollen → unterbinden.
    if ((atTop && dy > 0) || (atBottom && dy < 0)) e.preventDefault();
  };
  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchmove', onMove, { passive: false });
  return {
    destroy() {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
    },
  };
}

/**
 * Horizontale Chip-/Kartenleisten (overflow-x mit versteckter Scrollbar) am
 * Desktop per Mausrad scrollen: vertikales Rad-Delta wird in horizontales
 * Scrollen umgesetzt — sonst sind abgeschnittene Chips mit der Maus gar nicht
 * erreichbar. Echte Horizontal-Gesten (Trackpad, Shift+Rad) laufen nativ.
 */
export function wheelScrollX(node: HTMLElement) {
  const onWheel = (e: WheelEvent) => {
    if (node.scrollWidth <= node.clientWidth) return; // nichts zu scrollen
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // horizontale Geste → nativ
    node.scrollLeft += e.deltaY;
    e.preventDefault(); // Seite nicht mitscrollen (Action, weil Svelte onwheel passiv ist)
  };
  node.addEventListener('wheel', onWheel, { passive: false });
  return {
    destroy() {
      node.removeEventListener('wheel', onWheel);
    },
  };
}

/**
 * Bottom-Sheet per Wischen nach unten schließen (Touch).
 *
 * Wird auf das Sheet selbst gelegt. Die Geste greift nur, wenn der scrollbare
 * Inhalt GANZ OBEN steht (`[data-sheetscroll]`) — sonst würde jedes Scrollen im
 * Inhalt das Sheet mitziehen, und man käme nie an die unteren Einträge.
 *
 * Während der Geste folgt das Sheet dem Finger (ohne Transition, sonst hinkt
 * es hinterher); beim Loslassen entscheidet Strecke ODER Geschwindigkeit —
 * ein kurzer, schneller Wisch soll genauso schließen wie ein langsames Ziehen.
 */
export function swipeDownDismiss(
  node: HTMLElement,
  params: { enabled: boolean; onDismiss: () => void },
) {
  let { enabled, onDismiss } = params;
  const DISMISS_PX = 90;
  const DISMISS_VELOCITY = 0.5; // px/ms
  let startY = 0;
  let startedAt = 0;
  let dy = 0;
  let active = false;

  const scrollTopOf = () => {
    const scroller = node.querySelector<HTMLElement>('[data-sheetscroll]');
    return scroller ? scroller.scrollTop : 0;
  };

  const reset = (animate: boolean) => {
    node.style.transition = animate ? 'transform 150ms ease-out' : '';
    node.style.transform = '';
  };

  const onStart = (e: TouchEvent) => {
    // Im Desktop-Popover darf nichts gezogen werden (Touch-Notebooks!)
    if (!enabled || e.touches.length !== 1) return;
    // Nur starten, wenn oben — sonst gehört die Geste dem Inhalt.
    if (scrollTopOf() > 0) return;
    active = true;
    dy = 0;
    startY = e.touches[0]?.clientY ?? 0;
    startedAt = e.timeStamp;
    node.style.transition = '';
  };

  const onMove = (e: TouchEvent) => {
    if (!active || e.touches.length !== 1) return;
    dy = (e.touches[0]?.clientY ?? 0) - startY;
    if (dy <= 0) {
      // Nach oben gewischt: Geste abgeben, damit der Inhalt normal scrollt.
      active = false;
      reset(false);
      return;
    }
    node.style.transform = `translateY(${dy}px)`;
  };

  const onEnd = (e: TouchEvent) => {
    if (!active) return;
    active = false;
    const elapsed = Math.max(1, e.timeStamp - startedAt);
    if (dy > DISMISS_PX || dy / elapsed > DISMISS_VELOCITY) {
      onDismiss();
      // Position NICHT zurücksetzen: das Sheet fliegt gleich per Transition aus.
      return;
    }
    reset(true);
  };

  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchmove', onMove, { passive: true });
  node.addEventListener('touchend', onEnd, { passive: true });
  node.addEventListener('touchcancel', onEnd, { passive: true });
  return {
    update(next: { enabled: boolean; onDismiss: () => void }) {
      enabled = next.enabled;
      onDismiss = next.onDismiss;
      if (!enabled) reset(false);
    },
    destroy() {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
    },
  };
}
