// Video-Kapitel: entweder von der Origin-Instanz übernommen (PeerTube
// hasParts) oder aus Timecode-Zeilen der Beschreibung geparst
// (YouTube-Konvention: „0:00 Intro", „1:02:33 - Thema").

export interface Chapter {
  /** Startzeit in Sekunden */
  start: number;
  title: string;
}

const LINE_RE = /^\s*[-–•·]?\s*\(?(\d{1,2}(?::\d{1,2}){1,2})\)?\s*[-–—:·|]?\s+(\S.*?)\s*$/;

function toSeconds(stamp: string): number {
  const parts = stamp.split(':').map(Number);
  return parts.length === 3
    ? parts[0]! * 3600 + parts[1]! * 60 + parts[2]!
    : parts[0]! * 60 + parts[1]!;
}

/**
 * Kapitel aus einer Videobeschreibung lesen. Gültig nur, wenn mindestens zwei
 * Timecode-Zeilen existieren, die erste bei 0:00 beginnt und die Zeiten streng
 * aufsteigen (sonst sind es bloß zufällige Zeitangaben im Text).
 */
export function parseChaptersFromDescription(
  description: string | null | undefined,
  durationSeconds?: number | null,
): Chapter[] {
  if (!description) return [];
  const out: Chapter[] = [];
  for (const line of description.split(/\r?\n/)) {
    const m = line.match(LINE_RE);
    if (!m) continue;
    const start = toSeconds(m[1]!);
    if (durationSeconds && start >= durationSeconds) continue;
    out.push({ start, title: m[2]!.slice(0, 100) });
  }
  if (out.length < 2 || out[0]!.start !== 0) return [];
  for (let i = 1; i < out.length; i++) {
    if (out[i]!.start <= out[i - 1]!.start) return [];
  }
  return out;
}

/** Titel des Kapitels, in dem der Zeitpunkt `t` liegt (Kapitel sortiert). */
export function chapterAt(chapters: Chapter[], t: number): Chapter | null {
  let current: Chapter | null = null;
  for (const c of chapters) {
    if (c.start <= t) current = c;
    else break;
  }
  return current;
}
