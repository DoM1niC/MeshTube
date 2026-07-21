// Svelte-Action: öffnet auf einem Element ein Kontextmenü — per Rechtsklick
// (Desktop) oder Langdruck (Touch). Ruft `onOpen` mit der gewünschten Darstellung
// ('popover' am Cursor / 'sheet' als Bottom-Sheet) samt Koordinaten auf.
// Das native Kontextmenü / die Text-Auswahl wird dabei unterdrückt.
export type PressMenuVariant = 'popover' | 'sheet';

export interface PressMenuEvent {
  variant: PressMenuVariant;
  x: number;
  y: number;
}

export interface PressMenuOptions {
  onOpen: (event: PressMenuEvent) => void;
}

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 12;

export function pressMenu(node: HTMLElement, options: PressMenuOptions) {
  let opts = options;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  // true, sobald ein Langdruck ausgelöst hat — unterdrückt den darauf folgenden
  // Klick (sonst würde ein Mention-Link im Text direkt navigieren).
  let longFired = false;

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function onContextMenu(event: MouseEvent) {
    // Natives Menü / iOS-Callout nie zeigen — wir ersetzen es.
    event.preventDefault();
    // Touch-Langdruck feuert ebenfalls contextmenu; das übernimmt der Timer-Pfad,
    // hier also nur echte Maus-Rechtsklicks behandeln.
    if (longFired || timer) return;
    opts.onOpen({ variant: 'popover', x: event.clientX, y: event.clientY });
  }

  function onPointerDown(event: PointerEvent) {
    if (event.pointerType === 'mouse') return; // Maus läuft über contextmenu
    longFired = false;
    startX = event.clientX;
    startY = event.clientY;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      longFired = true;
      opts.onOpen({ variant: 'sheet', x: event.clientX, y: event.clientY });
    }, LONG_PRESS_MS);
  }

  function onPointerMove(event: PointerEvent) {
    if (!timer) return;
    // Bewegung > Schwelle ⇒ Scroll, kein Langdruck
    if (
      Math.abs(event.clientX - startX) > MOVE_CANCEL_PX ||
      Math.abs(event.clientY - startY) > MOVE_CANCEL_PX
    ) {
      clearTimer();
    }
  }

  function onPointerEnd() {
    clearTimer();
  }

  function onClickCapture(event: MouseEvent) {
    if (longFired) {
      event.preventDefault();
      event.stopPropagation();
      longFired = false;
    }
  }

  node.addEventListener('contextmenu', onContextMenu);
  node.addEventListener('pointerdown', onPointerDown);
  node.addEventListener('pointermove', onPointerMove);
  node.addEventListener('pointerup', onPointerEnd);
  node.addEventListener('pointercancel', onPointerEnd);
  node.addEventListener('pointerleave', onPointerEnd);
  node.addEventListener('click', onClickCapture, true);

  return {
    update(next: PressMenuOptions) {
      opts = next;
    },
    destroy() {
      clearTimer();
      node.removeEventListener('contextmenu', onContextMenu);
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('pointerup', onPointerEnd);
      node.removeEventListener('pointercancel', onPointerEnd);
      node.removeEventListener('pointerleave', onPointerEnd);
      node.removeEventListener('click', onClickCapture, true);
    },
  };
}
