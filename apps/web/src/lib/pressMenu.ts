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
  // Pointer-Typ des letzten pointerdown. Entscheidet im contextmenu-Handler, ob
  // ein Popover (Maus-Rechtsklick) oder ein Bottom-Sheet (Touch-Langdruck) gehört.
  // Default 'mouse', damit ein Tastatur-Kontextmenü (Kontextmenü-Taste) am Desktop
  // korrekt das Popover öffnet.
  let lastPointerType = 'mouse';

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function onContextMenu(event: MouseEvent) {
    // Natives Menü / iOS-Callout nie zeigen — wir ersetzen es.
    event.preventDefault();
    // Touch/Pen: Der Browser feuert bei Langdruck ebenfalls ein natives
    // `contextmenu` — teils BEVOR unser Timer greift, teils NACH einem
    // pointercancel, der den Timer schon gelöscht hat. Die Reihenfolge ist nicht
    // deterministisch; verließe man sich hier nur auf `timer`/`longFired`, öffnete
    // je nach Timing fälschlich das Desktop-Popover. Darum: jede Nicht-Maus-Geste
    // ist ein Langdruck → immer Bottom-Sheet, nie Popover.
    if (lastPointerType !== 'mouse') {
      if (longFired) return; // Timer war schneller, Sheet läuft bereits
      clearTimer();
      longFired = true;
      opts.onOpen({ variant: 'sheet', x: event.clientX, y: event.clientY });
      return;
    }
    // Echter Maus-Rechtsklick → Popover am Cursor.
    if (timer) return;
    opts.onOpen({ variant: 'popover', x: event.clientX, y: event.clientY });
  }

  function onPointerDown(event: PointerEvent) {
    lastPointerType = event.pointerType;
    if (event.pointerType === 'mouse') return; // Maus läuft über contextmenu
    longFired = false;
    startX = event.clientX;
    startY = event.clientY;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      longFired = true;
      opts.onOpen({ variant: 'sheet', x: startX, y: startY });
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
