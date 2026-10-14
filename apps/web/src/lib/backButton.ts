// Zentraler Dismiss-Stack für die Zurück-Geste. Offene Overlays (Bottom-Sheets,
// Dialoge, Menüs) legen hier einen Schließen-Handler ab, solange sie offen sind.
// Die native Back-Geste (siehe native.ts → initBackButton) schließt damit zuerst
// das oberste offene Overlay, statt sofort zurückzunavigieren.
//
// Nutzung in einer Komponente (schließt sich bei „Zurück", solange offen):
//   import { registerDismiss } from '#lib/backButton.ts';
//   $effect(() => {
//     if (open) return registerDismiss(() => (open = false));
//   });
// Der vom $effect zurückgegebene Cleanup deregistriert automatisch beim Schließen
// (open = false) oder beim Unmount.

const stack: Array<() => void> = [];

/**
 * Registriert einen Schließen-Handler und gibt eine Deregistrier-Funktion zurück
 * (direkt als $effect-Cleanup verwendbar).
 */
export function registerDismiss(close: () => void): () => void {
  stack.push(close);
  return () => {
    const i = stack.lastIndexOf(close);
    if (i !== -1) stack.splice(i, 1);
  };
}

/**
 * Schließt das zuletzt geöffnete Overlay.
 * @returns true, wenn ein Overlay geschlossen wurde (Zurück „verbraucht"),
 *          false, wenn nichts offen war (dann normal navigieren).
 */
export function dismissTopOverlay(): boolean {
  const close = stack.pop();
  if (!close) return false;
  close();
  return true;
}

/** Ist gerade ein per Zurück-Geste schließbares Overlay offen? */
export function hasOpenOverlay(): boolean {
  return stack.length > 0;
}
