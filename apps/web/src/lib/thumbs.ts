// Vorschaubilder in passender Größe (Server: services/thumbVariants.ts).
//
// Runner und Upload liefern 1280 px breite Standbilder, Shorts sogar 1280 × 2276
// — Karten zeigen sie mit 96 bis ~330 px. Die eigene Instanz liefert auf
// `?w=320` bzw. `?w=640` eine kleine Variante: Raster-Karten bekommen ein srcset
// (der Browser wählt nach Breite UND Pixeldichte), feste kleine Bilder direkt
// die 320er. Fremde Bilder (PeerTube & Co.) bleiben unverändert — die kennen
// den Parameter nicht. Eine ältere MeshTube-Instanz ignoriert ihn einfach.
import { resolveUrl } from '#lib/api.ts';

/** Standbilder, zu denen der Server Varianten erzeugt (Runner + eigene). */
const VARIANT_SOURCE =
  /\/media\/videos\/[^/?#]+\/(?:thumbs\/thumb-\d+|thumb-custom-\d+)\.webp(?:[?#]|$)/;

function withWidth(url: string, width: number): string {
  return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
}

/** Feste kleine Anzeige (Listen, Tabellen): die schmalere Variante — sonst das Original. */
export function thumbUrl(url: string | null, width: 320 | 640 = 320): string | null {
  const resolved = resolveUrl(url);
  return resolved && VARIANT_SOURCE.test(resolved) ? withWidth(resolved, width) : resolved;
}

/** srcset für Raster-Karten (mit `sizes` zu verwenden); undefined bei fremden Bildern. */
export function thumbSrcset(url: string | null): string | undefined {
  const resolved = resolveUrl(url);
  if (!resolved || !VARIANT_SOURCE.test(resolved)) return undefined;
  return `${withWidth(resolved, 320)} 320w, ${withWidth(resolved, 640)} 640w, ${resolved} 1280w`;
}
