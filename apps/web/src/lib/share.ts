import { isApp, pageUrl } from '$lib/api';
import { nativeShare } from '$lib/native';
import { toast } from '$lib/ui.svelte';

/**
 * Teilt einen Link zu einer Seite der Instanz.
 * - App: natives System-Share-Sheet (Capacitor Share) → andere Apps (WhatsApp …).
 * - Web (mobil): navigator.share; Desktop ohne Share-API → in die Zwischenablage.
 *
 * Die URL wird IMMER über pageUrl() gebaut, damit in der App die EXTERNE
 * Instanz-URL geteilt wird (nicht `http://localhost` der WebView).
 */
export async function shareLink(opts: {
  title?: string;
  text?: string;
  path: string;
}): Promise<void> {
  const url = pageUrl(opts.path);

  if (isApp()) {
    if (await nativeShare({ title: opts.title, text: opts.text, url })) return;
  } else if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ title: opts.title, text: opts.text, url });
    } catch {
      /* Nutzer hat abgebrochen o. Ä. — kein Zwischenablage-Fallback */
    }
    return;
  }

  // Fallback: in die Zwischenablage kopieren
  try {
    await navigator.clipboard.writeText(url);
    toast('Link kopiert.', 'success');
  } catch {
    toast('Teilen fehlgeschlagen.', 'error');
  }
}
