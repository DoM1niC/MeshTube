// Abfragen im Takt — aber nur, solange der Tab sichtbar ist.
//
// Ein Tab im Hintergrund fragte bisher weiter alle paar Sekunden ab (Aufrufe
// eines Videos alle 8 s, Live-Status alle 5–10 s, Glocke jede Minute). Browser
// bremsen versteckte Tabs erst nach Minuten auf einmal pro Minute herunter —
// bis dahin kostet jeder vergessene Tab den Server Anfragen, deren Ergebnis
// niemand sieht. Wird der Tab wieder sichtbar, holt der Takt sofort nach
// (der Stand ist dann veraltet) und läuft normal weiter.

/**
 * `fn` alle `ms` Millisekunden aufrufen, solange die Seite sichtbar ist.
 * Rückgabe: Aufräumen (passt direkt als Rückgabe eines $effect).
 */
export function pollWhileVisible(fn: () => unknown, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const start = () => {
    timer ??= setInterval(fn, ms);
  };
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      if (timer === null) void fn(); // war pausiert → Stand sofort nachholen
      start();
    } else {
      stop();
    }
  };
  if (document.visibilityState === 'visible') start();
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
