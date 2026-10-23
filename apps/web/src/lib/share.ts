import { pageUrl } from '#lib/api.ts';
import { openShareDialog } from '#lib/ui.svelte.ts';

/**
 * Teilt einen Link zu einer Seite der Instanz über das eigene Teilen-Popup
 * (ShareDialog) mit Link-Kopie, optionalem Start-Zeitstempel und Social-Zielen —
 * auf Desktop, Mobil und Fernseher einheitlich (am Fernseher mit QR-Code, ein
 * System-Share-Sheet haben die meisten TV-Geräte nicht, weitergeteilt wird am Handy).
 *
 * Die URL wird über pageUrl() gebaut — eine Stelle, an der sich die teilbare
 * Basis-URL ändern ließe, ohne jeden Aufrufer anzufassen.
 */
export async function shareLink(opts: {
  title?: string;
  text?: string;
  path: string;
  /** Aktuelle Wiedergabezeit (Sekunden) → aktiviert „Anfangen bei" im Popup */
  startAtSeconds?: number | null;
  /** Einbettungscode im Popup anbieten (Standard: nach URL entscheiden) */
  embeddable?: boolean | null;
}): Promise<void> {
  openShareDialog({
    title: opts.title,
    url: pageUrl(opts.path),
    startAtSeconds: opts.startAtSeconds,
    embeddable: opts.embeddable,
  });
}
