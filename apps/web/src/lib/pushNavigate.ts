// Klick auf eine Push-Benachrichtigung: Der Service Worker (static/push-sw.js)
// bittet einen offenen Tab, SELBST zum Ziel zu wechseln. Sein eigenes
// `client.navigate()` lüde den Tab neu — laufende Uploads (uploadQueue),
// Miniplayer und Watch Party wären weg. Antwortet hier niemand, fällt der
// Worker auf `navigate()` bzw. ein neues Fenster zurück.
import { goto } from '$app/navigation';

/** Einmal im Root-Layout (Client). Rückgabe: aufräumen. */
export function listenForPushNavigation(): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown; url?: unknown } | null;
    if (data?.type !== 'meshtube-navigate' || typeof data.url !== 'string') return;
    // Nur eigene relative Pfade — nie eine fremde Adresse aus einer Nachricht
    if (!data.url.startsWith('/') || data.url.startsWith('//')) return;
    // Erst bestätigen, dann wechseln: Der Worker wartet nur kurz auf die Antwort
    event.ports[0]?.postMessage({ ok: true });
    void goto(data.url);
  };
  navigator.serviceWorker.addEventListener('message', onMessage);
  return () => navigator.serviceWorker.removeEventListener('message', onMessage);
}
