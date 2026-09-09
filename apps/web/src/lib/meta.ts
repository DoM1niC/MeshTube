// Helfer für Link-Vorschauen (Open Graph / Twitter Cards).
//
// Vorschau-Crawler (Mastodon, Discord, Slack, WhatsApp, Signal, X) holen die
// Seite EINMAL und lesen nur das ausgelieferte HTML — sie führen kein
// JavaScript aus und kennen weder `resolveUrl()` noch den Media-Basis-Pfad.
// Deshalb müssen alle `og:`-URLs absolut sein und im SSR-Durchlauf stehen.

/** Relativen Medien-/Seitenpfad zur absoluten URL machen (null bleibt null). */
export function absoluteUrl(origin: string, url: string | null | undefined): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * Beschreibungstext für `<meta name="description">` / `og:description`:
 * eine Zeile, gekürzt. Beschreibungen sind bei uns Markdown mit Zeilenumbrüchen —
 * roh übernommen ergäbe das eine mehrzeilige Vorschau mit `##`-Resten.
 */
export function metaDescription(text: string | null | undefined, fallback: string): string {
  const flat = (text ?? '')
    .replace(/^\s*#{1,6}\s+/gm, '') // Überschriften-Marker
    .replace(/[*_`~>]/g, '') // Auszeichnungen
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [Text](URL) → Text
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return fallback;
  return flat.length > 200 ? `${flat.slice(0, 199).trimEnd()}…` : flat;
}

export type PreviewImage = { url: string; card: 'summary' | 'summary_large_image' };

/**
 * Vorschaubild für eine Karte wählen: das erste vorhandene BREITE Bild
 * (Live-Standbild, Kanal-Banner, Playlist-Cover) ergibt die große Karte,
 * sonst der quadratische Avatar die kleine, sonst das Instanz-Logo.
 *
 * Die Kartengröße hängt am Seitenverhältnis, nicht am Geschmack: Crawler
 * beschneiden `summary_large_image` auf ~1.91:1 — von einem quadratischen
 * Avatar bliebe darin ein Streifen aus der Bildmitte übrig.
 */
export function previewImage(
  origin: string,
  wide: string | null | undefined,
  square?: string | null,
): PreviewImage {
  const wideUrl = absoluteUrl(origin, wide);
  if (wideUrl) return { url: wideUrl, card: 'summary_large_image' };
  const squareUrl = absoluteUrl(origin, square);
  if (squareUrl) return { url: squareUrl, card: 'summary' };
  return { url: `${origin}/og-image.png`, card: 'summary_large_image' };
}
