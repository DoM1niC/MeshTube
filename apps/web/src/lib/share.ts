import { isApp, pageUrl } from '#lib/api.ts';
import { nativeShare } from '#lib/native.ts';
import { tv } from '#lib/tv.svelte.ts';
import { openShareDialog, toast } from '#lib/ui.svelte.ts';
import { t } from '#lib/i18n/index.svelte.ts';

/**
 * Teilt einen Link zu einer Seite der Instanz.
 * - App: natives System-Share-Sheet (Capacitor Share) → andere Apps (WhatsApp …).
 * - Web: eigenes Teilen-Popup (ShareDialog) mit Link-Kopie, optionalem
 *   Start-Zeitstempel und Social-Zielen (Desktop wie Mobil einheitlich).
 * - Fernseher (auch in der App): dasselbe Popup mit QR-Code — ein System-
 *   Share-Sheet haben die meisten TV-Geräte nicht, weitergeteilt wird am Handy.
 *
 * Die URL wird IMMER über pageUrl() gebaut, damit in der App die EXTERNE
 * Instanz-URL geteilt wird (nicht `http://localhost` der WebView).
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
  const url = pageUrl(opts.path);

  if (isApp() && !tv.active) {
    if (await nativeShare({ title: opts.title, text: opts.text, url })) return;
    // Native Freigabe nicht verfügbar → Zwischenablage als Fallback
    try {
      await navigator.clipboard.writeText(url);
      toast(t('share.linkCopied'), 'success');
    } catch {
      toast(t('share.failed'), 'error');
    }
    return;
  }

  // Web (Desktop + Mobil): eigenes Popup öffnen
  openShareDialog({
    title: opts.title,
    url,
    startAtSeconds: opts.startAtSeconds,
    embeddable: opts.embeddable,
  });
}
