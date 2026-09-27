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

/**
 * Strukturierte Daten (schema.org) als Inhalt für
 * `<svelte:element this={'script'} type="application/ld+json">{…}</svelte:element>`.
 * Titel und Beschreibung sind Nutzertext: `<`, `>` und `&` werden als
 * Unicode-Escapes geschrieben — ein „</script>" im Titel beendete sonst das
 * Element, und Sveltes Text-Maskierung (&amp;) hätte nichts mehr zu verändern,
 * was das JSON verfälschen könnte.
 */
export function jsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

/** ISO-8601-Dauer (PT1H2M3S), wie schema.org sie verlangt. */
export function isoDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s % 60 || (!h && !m) ? `${s % 60}S` : ''}`;
}

/**
 * schema.org `VideoObject` — damit zeigen Suchmaschinen ein Video als Video
 * (Vorschaubild, Dauer, Datum). Die og:-Tags oben dienen Link-Vorschauen, nicht
 * der Suche. Nur für öffentliche Videos einbinden.
 */
export function videoObject(input: {
  origin: string;
  path: string;
  title: string;
  description: string;
  thumbnailUrl: string | null;
  publishedAt: number | null;
  durationSeconds: number | null;
  views: number;
  embedUrl: string | null;
  channel: { name: string; handle: string };
}): Record<string, unknown> {
  const thumbnail = absoluteUrl(input.origin, input.thumbnailUrl);
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: input.title,
    description: input.description,
    url: `${input.origin}${input.path}`,
    ...(thumbnail ? { thumbnailUrl: [thumbnail] } : {}),
    ...(input.publishedAt ? { uploadDate: new Date(input.publishedAt).toISOString() } : {}),
    ...(input.durationSeconds ? { duration: isoDuration(input.durationSeconds) } : {}),
    ...(input.embedUrl ? { embedUrl: input.embedUrl } : {}),
    interactionStatistic: {
      '@type': 'InteractionCounter',
      interactionType: { '@type': 'WatchAction' },
      userInteractionCount: input.views,
    },
    author: {
      '@type': 'Person',
      name: input.channel.name,
      url: `${input.origin}/channel/@${input.channel.handle}`,
    },
  };
}
