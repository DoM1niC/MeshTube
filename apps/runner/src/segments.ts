// Untertitel ohne Zeitstempel vom Erkenner: Liefert ein Server nur den Text
// (Qwen3-ASR, viele „OpenAI-kompatible" Dienste ohne vtt/verbose_json), kommen
// die Zeiten aus dem Schnitt. Die Tonspur wird an Sprechpausen in kurze
// Abschnitte geteilt, jeder einzeln erkannt, und die Cue-Zeit ist die des
// Abschnitts. Reine Rechnung, ohne ffmpeg und Netz — `whisper.ts` ruft sie auf.

export const SAMPLE_RATE = 16000;
export const BYTES_PER_SEC = SAMPLE_RATE * 2; // s16le mono

/** Länge eines Messfensters für die Lautstärke (Sekunden) */
export const FRAME_SEC = 0.02;
const FRAME_SAMPLES = SAMPLE_RATE * FRAME_SEC;

// Ein Abschnitt soll als Untertitel lesbar bleiben (Ziel ~6 s) und dem Erkenner
// trotzdem genug Zusammenhang geben; unter 2 s wird die Erkennung unzuverlässig.
const TARGET_SEC = 6;
const MIN_SEC = 2;
const MAX_SEC = 10;
/** Ab dieser Länge gilt eine leise Stelle als Sprechpause */
const PAUSE_SEC = 0.25;
/** Pausen ab dieser Länge sind meist Satzgrenzen — dort wird bevorzugt geschnitten */
const SENTENCE_PAUSE_SEC = 0.5;

export interface Chunk {
  /** Schnittgrenzen in der Tonspur (Sekunden) — das geht an den Erkenner */
  start: number;
  end: number;
  /** Anzeigezeit des Untertitels: ohne die Pausen an den Rändern */
  speechStart: number;
  speechEnd: number;
  /** Gesprochene Stücke dazwischen — an ihren Pausen richten sich die Cues aus */
  speech: [number, number][];
}

/** Lautstärke je Messfenster in dB (RMS) aus rohem s16le-PCM; hält einen Rest für den nächsten Block. */
export class LoudnessMeter {
  readonly frames: number[] = [];
  private sum = 0;
  private count = 0;
  private odd: number | null = null;

  push(data: Buffer): void {
    let i = 0;
    // Ein Blockende kann ein Sample in der Mitte teilen
    if (this.odd !== null && data.length > 0) {
      this.sample((((data[0]! << 8) | this.odd) << 16) >> 16);
      this.odd = null;
      i = 1;
    }
    for (; i + 1 < data.length; i += 2) this.sample(data.readInt16LE(i));
    if (i < data.length) this.odd = data[i]!;
  }

  private sample(value: number): void {
    this.sum += value * value;
    if (++this.count === FRAME_SAMPLES) {
      this.frames.push(10 * Math.log10(this.sum / this.count / (32768 * 32768) + 1e-10));
      this.sum = 0;
      this.count = 0;
    }
  }
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? -100;
}

/**
 * Sprechpausen als [Beginn, Ende] in Sekunden. Die Schwelle richtet sich nach
 * der Aufnahme selbst (zwischen Grundrauschen und Sprachpegel): Eine feste
 * Schwelle fände bei Musik im Hintergrund keine einzige Pause, bei einer
 * leisen Aufnahme nur Pausen.
 */
export function findPauses(frames: number[]): [number, number][] {
  if (frames.length === 0) return [];
  // über 100 ms glätten — einzelne leise Fenster mitten im Wort sind keine Pause
  const smooth = frames.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(frames.length - 1, i + 2); k++) {
      sum += frames[k]!;
      n++;
    }
    return sum / n;
  });
  const sorted = [...smooth].sort((a, b) => a - b);
  const floor = percentile(sorted, 0.1);
  const speech = percentile(sorted, 0.9);
  // durchgehend gleich laut (Musik, Rauschen) oder durchgehend still: keine Pausen zu finden
  if (speech - floor < 8) return [];
  const threshold = floor + Math.max(4, (speech - floor) * 0.3);

  const pauses: [number, number][] = [];
  let from: number | null = null;
  for (let i = 0; i <= smooth.length; i++) {
    const quiet = i < smooth.length && smooth[i]! < threshold;
    if (quiet && from === null) from = i;
    if (!quiet && from !== null) {
      if ((i - from) * FRAME_SEC >= PAUSE_SEC) pauses.push([from * FRAME_SEC, i * FRAME_SEC]);
      from = null;
    }
  }
  return pauses;
}

/** Leiseste Stelle in [from, to] — der Notschnitt, wenn dort keine Pause liegt. */
function quietestAt(frames: number[], from: number, to: number): number {
  let best = Math.floor(from / FRAME_SEC);
  const last = Math.min(frames.length - 1, Math.floor(to / FRAME_SEC));
  for (let i = best; i <= last; i++) if (frames[i]! < frames[best]!) best = i;
  return best * FRAME_SEC;
}

/** Abschnitte für die Erkennung: geschnitten in Pausen, sonst an der leisesten Stelle. */
export function planChunks(frames: number[], pauses = findPauses(frames)): Chunk[] {
  const duration = frames.length * FRAME_SEC;
  const chunks: Chunk[] = [];
  let pos = 0;
  while (duration - pos > 0.2) {
    let end = duration;
    if (duration - pos > MAX_SEC) {
      const inReach = pauses
        .map(([s, e]) => ({ mid: (s + e) / 2, length: e - s }))
        .filter((p) => p.mid >= pos + MIN_SEC && p.mid <= pos + MAX_SEC);
      const sentence = inReach.filter((p) => p.length >= SENTENCE_PAUSE_SEC);
      const pool = sentence.length > 0 ? sentence : inReach;
      const nearTarget = (mid: number) => Math.abs(mid - (pos + TARGET_SEC));
      end =
        pool.length > 0
          ? pool.reduce((best, p) => (nearTarget(p.mid) < nearTarget(best.mid) ? p : best)).mid
          : quietestAt(frames, pos + TARGET_SEC - 2, pos + MAX_SEC);
    }
    // Ränder, die in einer Pause liegen, gehören nicht zur Anzeigezeit
    const lead = pauses.find(([s, e]) => s <= pos && e > pos);
    const tail = pauses.find(([s, e]) => s < end && e >= end);
    const speechStart = lead ? Math.min(lead[1], end) : pos;
    const speechEnd = tail ? Math.max(tail[0], speechStart) : end;
    // reine Stille gar nicht erst erkennen lassen (Erkenner erfinden dort Text)
    if (speechEnd - speechStart >= 0.3) {
      // Pausen im Inneren teilen den Abschnitt in gesprochene Stücke
      const speech: [number, number][] = [];
      let from = speechStart;
      for (const [s, e] of pauses) {
        if (s <= speechStart || e >= speechEnd) continue;
        speech.push([from, s]);
        from = e;
      }
      speech.push([from, speechEnd]);
      chunks.push({ start: pos, end, speechStart, speechEnd, speech });
    }
    pos = end;
  }
  return chunks;
}

// ── Text → Cues ─────────────────────────────────────────────────────

const LINE_CHARS = 42;
const CUE_CHARS = LINE_CHARS * 2;

/** Auf zwei etwa gleich lange Zeilen umbrechen (nur an Wortgrenzen). */
function wrapTwoLines(text: string): string {
  if (text.length <= LINE_CHARS) return text;
  const middle = text.length / 2;
  let best = -1;
  for (let i = text.indexOf(' '); i !== -1; i = text.indexOf(' ', i + 1)) {
    if (best === -1 || Math.abs(i - middle) < Math.abs(best - middle)) best = i;
  }
  return best === -1 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

/** Text in Stücke bis `max` Zeichen — bevorzugt nach Satzzeichen, sonst am Wort. */
function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    // letzte Satz- bzw. Teilsatzgrenze in der hinteren Hälfte, sonst letztes Leerzeichen
    let cut = -1;
    for (const m of window.matchAll(/[.!?…;:,]\s/g)) if (m.index >= max / 2) cut = m.index + 1;
    if (cut === -1) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Ein Stück Text gleichmäßig über [start, end] legen, bei Überlänge auf mehrere Cues. */
function spread(text: string, start: number, end: number): Cue[] {
  const parts = splitText(text, CUE_CHARS);
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const cues: Cue[] = [];
  let at = start;
  for (const [i, part] of parts.entries()) {
    const until = i === parts.length - 1 ? end : at + ((end - start) * part.length) / total;
    cues.push({ start: at, end: until, text: wrapTwoLines(part) });
    at = until;
  }
  return cues;
}

/**
 * Erkannten Text eines Abschnitts auf Cues verteilen. Wort-Zeiten gibt es
 * nicht, wohl aber die gemessenen Pausen: `speech` sind die gesprochenen
 * Stücke des Abschnitts. Der Text wird an den Wortgrenzen geteilt, die nach
 * Sprechzeit zu den Pausen passen — bevorzugt hinter einem Satzzeichen, dort
 * macht man beim Sprechen Pause. So steht ein Untertitel, solange er gesprochen
 * wird, und in der Pause steht nichts. Höchstens zwei Zeilen je Cue.
 */
export function cuesForChunk(text: string, speech: [number, number][]): Cue[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || speech.length === 0) return [];
  const spoken = speech.reduce((sum, [s, e]) => sum + (e - s), 0);
  // Wortgrenzen als Zeichenposition (Beginn des nächsten Worts)
  const breaks: { at: number; afterMark: boolean }[] = [];
  for (let i = clean.indexOf(' '); i !== -1; i = clean.indexOf(' ', i + 1)) {
    breaks.push({ at: i + 1, afterMark: /[.!?…;:,]/.test(clean[i - 1] ?? '') });
  }

  const cues: Cue[] = [];
  let textFrom = 0;
  let timeFrom = speech[0]![0];
  let elapsed = 0;
  for (const [i, [s, e]] of speech.entries()) {
    elapsed += e - s;
    const last = i === speech.length - 1;
    // Stelle im Text, an der diese Pause nach Sprechzeit liegen müsste
    const ideal = (elapsed / spoken) * clean.length;
    const reach = Math.max(10, clean.length * 0.12);
    const near = breaks.filter((b) => b.at > textFrom + 1 && Math.abs(b.at - ideal) <= reach);
    const pool = near.some((b) => b.afterMark) ? near.filter((b) => b.afterMark) : near;
    const cut = last
      ? clean.length
      : pool.reduce<number | null>(
          (best, b) =>
            best === null || Math.abs(b.at - ideal) < Math.abs(best - ideal) ? b.at : best,
          null,
        );
    // Keine passende Wortgrenze (sehr kurzes Stück, etwa ein Atmer): Das Stück
    // geht im nächsten Cue auf, die Pause dazwischen wird überbrückt.
    if (cut === null) continue;
    const piece = clean.slice(textFrom, cut).trim();
    if (piece) cues.push(...spread(piece, timeFrom, e));
    textFrom = cut;
    timeFrom = speech[i + 1]?.[0] ?? e;
  }
  return cues;
}

function stamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(
    Math.floor(ms / 1000) % 60,
  )}.${pad(ms % 1000, 3)}`;
}

export function cuesToVtt(cues: Cue[]): string {
  // Ein Cue soll lange genug stehen, um gelesen zu werden — aber nie in den nächsten hinein
  const body = cues
    .map((cue, i) => {
      const next = cues[i + 1]?.start ?? Infinity;
      const end = Math.min(Math.max(cue.end, cue.start + 1), Math.max(next, cue.end));
      return `${stamp(cue.start)} --> ${stamp(end)}\n${cue.text}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

/** WAV-Kopf für ein Stück s16le-PCM (16 kHz mono). */
export function wavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SEC, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}
