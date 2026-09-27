// Kleine Varianten der Vorschaubilder (?w=320 bzw. ?w=640 an der Bild-URL).
//
// Runner und Upload erzeugen Vorschaubilder in 1280 px Breite (Shorts sogar
// 1280 × 2276) — angezeigt werden sie in Karten von 96 bis ~330 px. Eine
// Startseite mit rund 36 Karten lud so etwa 3 MB Bilder. Die Karten fragen
// deshalb per srcset nach einer passenden Breite; die Variante entsteht beim
// ersten Abruf (sharp) neben dem Original und wird danach direkt ausgeliefert.
// Der Zugriffsschutz bleibt der des Originals (gleicher Pfad, app.ts).
//
// Bewusst beim Abruf statt beim Transcode: So bekommen auch alle schon
// vorhandenen Videos kleine Bilder, ohne Nachrechnen und ohne Runner-Änderung.
// Klappt etwas nicht, gibt es einfach das Original.
import { readFile, rename, rm, stat } from 'node:fs/promises';
import sharp from 'sharp';
import { mediaFilePath } from './media.js';

export const THUMB_VARIANT_WIDTHS = [320, 640] as const;

/**
 * Nur Vorschaubilder von Videos: Standbilder des Runners (thumbs/thumb-N.webp)
 * und eigene (thumb-custom-<zeit>.webp). Das animierte Hover-Vorschaubild
 * (preview.webp) ist ohnehin klein, Avatare/Banner haben feste Größen.
 */
const VARIANT_SOURCE = /^videos\/[^/]+\/(?:thumbs\/thumb-\d+|thumb-custom-\d+)\.webp$/;

/** Gewünschte Breite aus der Anfrage — null, wenn keine Variante in Frage kommt. */
export function requestedThumbWidth(url: string, relPath: string): number | null {
  if (!VARIANT_SOURCE.test(relPath)) return null;
  const query = url.indexOf('?');
  if (query < 0) return null;
  const width = Number(new URLSearchParams(url.slice(query + 1)).get('w'));
  return (THUMB_VARIANT_WIDTHS as readonly number[]).includes(width) ? width : null;
}

export function thumbVariantPath(relPath: string, width: number): string {
  return relPath.replace(/\.webp$/, `.w${width}.webp`);
}

const inflight = new Map<string, Promise<string | null>>();

/**
 * Variante sicherstellen und ihren Pfad liefern; null = Original ausliefern
 * (fehlt, ist schon schmal genug). Ist das Original jünger als die Variante —
 * ein neuer Schnitt schreibt thumbs/thumb-1.webp unter DEMSELBEN Namen —, wird
 * sie neu erzeugt. Gleichzeitige Abrufe derselben Variante teilen sich die Arbeit.
 */
export function ensureThumbVariant(relPath: string, width: number): Promise<string | null> {
  const target = thumbVariantPath(relPath, width);
  const running = inflight.get(target);
  if (running) return running;
  const job = (async () => {
    const [source, existing] = await Promise.all([
      stat(mediaFilePath(relPath)).catch(() => null),
      stat(mediaFilePath(target)).catch(() => null),
    ]);
    if (!source) return null;
    if (existing && existing.mtimeMs >= source.mtimeMs) return target;
    // Als Buffer, nicht über den Dateinamen: libvips cacht Datei-Eingaben nach
    // Namen und lieferte nach einem neuen Standbild sonst das alte Bild
    const image = sharp(await readFile(mediaFilePath(relPath)));
    const { width: sourceWidth } = await image.metadata();
    if (!sourceWidth || sourceWidth <= width) return null;
    // Erst fertig schreiben, dann umbenennen — ein paralleler Abruf aus einem
    // anderen Prozess sieht nie eine halbe Datei
    const temp = `${mediaFilePath(target)}.${process.pid}.tmp`;
    await image.resize({ width }).webp({ quality: 75 }).toFile(temp);
    await rename(temp, mediaFilePath(target));
    return target;
  })().finally(() => inflight.delete(target));
  inflight.set(target, job);
  return job;
}

/** Varianten eines Vorschaubilds entfernen (das Original wird ersetzt/gelöscht). */
export async function deleteThumbVariants(relPath: string | null | undefined): Promise<void> {
  if (!relPath) return;
  await Promise.all(
    THUMB_VARIANT_WIDTHS.map((width) =>
      rm(mediaFilePath(thumbVariantPath(relPath, width)), { force: true }),
    ),
  );
}
