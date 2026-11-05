// Passt der INHALT einer hochgeladenen Datei zu ihrer Endung? Bisher prüfte der
// Upload nur den Dateinamen: Eine umbenannte Datei (Text, Bild, Archiv als
// „video.mp4“) wurde vollständig hochgeladen, als Original gespeichert, zählte
// ins Kontingent und fiel erst beim Runner auf (ffprobe) – nach der ganzen
// Übertragung und einem verschwendeten Job.
//
// Geprüft wird nur die Container-FAMILIE, nicht der Codec: ISO-BMFF (mp4, mov –
// erste Box an Byte 4) bzw. Matroska/EBML (mkv, webm). Eine .mp4, die eigentlich
// QuickTime ist, oder eine .webm, die eigentlich Matroska ist, liest ffmpeg
// trotzdem – solche Fälle sollen nicht scheitern.

export type VideoContainer = 'isobmff' | 'matroska';

/** So viele Bytes vom Dateianfang reichen für die Erkennung. */
export const SIGNATURE_BYTES = 16;

/**
 * Typen der ersten Box einer ISO-BMFF-Datei. `ftyp` ist der Normalfall; ältere
 * QuickTime-Dateien beginnen auch mit `moov`, `mdat`, `wide`, `free`, `skip`
 * oder `pnot` (Vorschau).
 */
const ISOBMFF_FIRST_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

const CONTAINER_BY_EXTENSION: Record<string, VideoContainer> = {
  mp4: 'isobmff',
  m4v: 'isobmff',
  mov: 'isobmff',
  mkv: 'matroska',
  webm: 'matroska',
};

/** Container aus den ersten Bytes; null = keiner der bekannten. */
export function sniffContainer(head: Uint8Array): VideoContainer | null {
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    return 'matroska';
  }
  if (head.length >= 8) {
    const box = String.fromCharCode(head[4]!, head[5]!, head[6]!, head[7]!);
    if (ISOBMFF_FIRST_BOXES.has(box)) return 'isobmff';
  }
  return null;
}

/**
 * Passt der Inhalt zur Endung? Unbekannte Endungen gelten als passend – kommt
 * ein weiteres Format in `uploadFormatOptions`, entscheidet bis zur Ergänzung
 * hier weiter der Runner.
 */
export function contentMatchesExtension(extension: string, head: Uint8Array): boolean {
  const expected = CONTAINER_BY_EXTENSION[extension.toLowerCase()];
  if (!expected) return true;
  return sniffContainer(head) === expected;
}
