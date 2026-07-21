// Nativer Wyoming-Protokoll-Client für Untertitel (z. B. wyoming-whisper /
// wyoming-whisper-intel, Port 10300). Wyoming ist KEIN HTTP: Events werden über
// TCP als JSONL-Header (+ optionaler JSON-„data"-Block + Binär-Payload) gesendet.
//
// Wichtig: Wyoming-ASR liefert im `transcript`-Event nur den FERTIGEN TEXT —
// KEINE Segment-/Wort-Zeitstempel. Für zeitgenaue Untertitel zerlegen wir die
// Tonspur deshalb selbst per ffmpeg-silencedetect in Sprech-Segmente, schicken
// jedes einzeln zu Wyoming und vergeben die Cue-Zeiten aus den Segmentgrenzen.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { env } from './env.js';

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // s16le
const BYTES_PER_SEC = SAMPLE_RATE * BYTES_PER_SAMPLE;
// Ober-/Untergrenzen für Sprech-Segmente (Whisper mag Kontext; zu kurz = ungenau)
const MAX_SEGMENT_SEC = 20;
const MIN_SEGMENT_SEC = 0.4;

interface WyomingEvent {
  type: string;
  data?: Record<string, unknown>;
  payload?: Buffer;
}

function encodeEvent(ev: WyomingEvent): Buffer {
  const header: Record<string, unknown> = { type: ev.type };
  let dataBytes: Buffer | undefined;
  if (ev.data !== undefined) {
    dataBytes = Buffer.from(JSON.stringify(ev.data), 'utf8');
    header.data_length = dataBytes.length;
  }
  if (ev.payload && ev.payload.length > 0) header.payload_length = ev.payload.length;
  const parts: Buffer[] = [Buffer.from(`${JSON.stringify(header)}\n`, 'utf8')];
  if (dataBytes) parts.push(dataBytes);
  if (ev.payload && ev.payload.length > 0) parts.push(ev.payload);
  return Buffer.concat(parts);
}

// Inkrementeller Event-Leser über einem TCP-Socket (Header-Zeile + data + payload).
class WyomingConnection {
  private buf = Buffer.alloc(0);
  private waiters: (() => void)[] = [];
  private closed = false;
  private err: Error | null = null;

  constructor(private sock: net.Socket) {
    sock.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.notify();
    });
    sock.on('error', (e: Error) => {
      this.err = e;
      this.closed = true;
      this.notify();
    });
    sock.on('close', () => {
      this.closed = true;
      this.notify();
    });
  }

  private notify() {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  private waitData(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  write(ev: WyomingEvent) {
    this.sock.write(encodeEvent(ev));
  }

  end() {
    this.sock.end();
  }

  async readEvent(): Promise<WyomingEvent | null> {
    for (;;) {
      const nl = this.buf.indexOf(0x0a);
      if (nl >= 0) {
        let header: {
          type: string;
          data?: Record<string, unknown>;
          data_length?: number;
          payload_length?: number;
        };
        try {
          header = JSON.parse(this.buf.subarray(0, nl).toString('utf8'));
        } catch {
          throw new Error('Wyoming: ungültiger Event-Header (kein JSON).');
        }
        const dataLen = header.data_length ?? 0;
        const payloadLen = header.payload_length ?? 0;
        const total = nl + 1 + dataLen + payloadLen;
        if (this.buf.length >= total) {
          let off = nl + 1;
          let data = header.data; // manche Server legen data inline in den Header
          if (dataLen > 0) {
            data = JSON.parse(this.buf.subarray(off, off + dataLen).toString('utf8'));
            off += dataLen;
          }
          let payload: Buffer | undefined;
          if (payloadLen > 0) {
            payload = Buffer.from(this.buf.subarray(off, off + payloadLen));
          }
          this.buf = this.buf.subarray(total);
          return { type: header.type, data, payload };
        }
      }
      if (this.err) throw this.err;
      if (this.closed) return null;
      await this.waitData();
    }
  }
}

function parseWyomingUrl(raw: string): { host: string; port: number } {
  const url = new URL(raw);
  return { host: url.hostname, port: Number(url.port) || 10300 };
}

// ffmpeg ausführen und stderr zurückgeben (silencedetect/Fehlermeldungen).
function runFfmpeg(args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(env.FFMPEG_PATH, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + String(chunk)).slice(-16000);
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      reject(
        e.code === 'ENOENT'
          ? new Error(`ffmpeg nicht gefunden (FFMPEG_PATH=${env.FFMPEG_PATH}).`)
          : e,
      );
    });
    child.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg beendete mit Code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

// Sprech-Segmente [start,end] via silencedetect. Fällt auf feste Fenster zurück,
// wenn keine Stille erkannt wird; kappt lange Segmente bei MAX_SEGMENT_SEC.
async function detectSpeechSegments(
  inputPath: string,
  totalSec: number,
): Promise<[number, number][]> {
  const stderr = await runFfmpeg([
    '-i',
    inputPath,
    '-af',
    'silencedetect=noise=-30dB:d=0.4',
    '-f',
    'null',
    '-',
  ]);
  const silences: [number, number][] = [];
  let curStart: number | null = null;
  for (const line of stderr.split('\n')) {
    const ms = /silence_start:\s*([\d.]+)/.exec(line);
    if (ms) curStart = parseFloat(ms[1]!);
    const me = /silence_end:\s*([\d.]+)/.exec(line);
    if (me && curStart !== null) {
      silences.push([curStart, parseFloat(me[1]!)]);
      curStart = null;
    }
  }
  if (curStart !== null) silences.push([curStart, totalSec]);

  // Sprache = Komplement der Stille-Intervalle
  const speech: [number, number][] = [];
  let pos = 0;
  for (const [s, e] of silences) {
    if (s > pos) speech.push([pos, s]);
    pos = Math.max(pos, e);
  }
  if (pos < totalSec) speech.push([pos, totalSec]);
  if (speech.length === 0) speech.push([0, totalSec]);

  // Lange Segmente hart bei MAX kappen (langer Monolog ohne Pause)
  const out: [number, number][] = [];
  for (const [s, e] of speech) {
    let a = s;
    while (e - a > MAX_SEGMENT_SEC) {
      out.push([a, a + MAX_SEGMENT_SEC]);
      a += MAX_SEGMENT_SEC;
    }
    if (e - a >= MIN_SEGMENT_SEC) out.push([a, e]);
  }
  return out;
}

// Ein Segment (rohes s16le-PCM) an Wyoming schicken und den Transkript-Text holen.
async function transcribeSegment(
  host: string,
  port: number,
  lang: string,
  pcm: Buffer,
): Promise<string> {
  const sock = net.connect({ host, port });
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', resolve);
    sock.once('error', reject);
  });
  const conn = new WyomingConnection(sock);
  try {
    conn.write({ type: 'transcribe', data: { language: lang } });
    conn.write({
      type: 'audio-start',
      data: { rate: SAMPLE_RATE, width: BYTES_PER_SAMPLE, channels: 1, timestamp: 0 },
    });
    const CHUNK = BYTES_PER_SEC; // 1-s-Häppchen
    let ts = 0;
    for (let i = 0; i < pcm.length; i += CHUNK) {
      const slice = pcm.subarray(i, Math.min(i + CHUNK, pcm.length));
      conn.write({
        type: 'audio-chunk',
        data: { rate: SAMPLE_RATE, width: BYTES_PER_SAMPLE, channels: 1, timestamp: ts },
        payload: Buffer.from(slice),
      });
      ts += Math.round((slice.length / BYTES_PER_SEC) * 1000);
    }
    conn.write({ type: 'audio-stop', data: { timestamp: ts } });

    for (;;) {
      const ev = await conn.readEvent();
      if (!ev) throw new Error('Wyoming-Server hat die Verbindung ohne Transkript geschlossen.');
      if (ev.type === 'transcript') {
        const text = ev.data?.text;
        return typeof text === 'string' ? text.trim() : '';
      }
      // andere Events (audio-*, info, …) ignorieren
    }
  } finally {
    conn.end();
  }
}

function formatVttTime(t: number): string {
  const ms = Math.round((t - Math.floor(t)) * 1000);
  const total = Math.floor(t);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}.${p(ms, 3)}`;
}

/**
 * Transkribiert via Wyoming und schreibt WebVTT. Da Wyoming keine Zeitstempel
 * liefert, kommt die Cue-Zeit aus der eigenen (Stille-basierten) Segmentierung.
 */
export async function transcribeViaWyoming(
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const { host, port } = parseWyomingUrl(env.WHISPER_URL);

  // 1) Tonspur als rohes s16le-PCM (16 kHz mono) — exakt per Byte-Offset schneidbar
  const pcmPath = path.join(workDir, 'whisper-audio.pcm');
  await runFfmpeg([
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(SAMPLE_RATE),
    '-f',
    's16le',
    '-acodec',
    'pcm_s16le',
    pcmPath,
  ]).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not contain any stream|Output file .* streams/i.test(msg)) {
      throw new Error('Das Video hat keine Tonspur — Transkription nicht möglich.');
    }
    throw err;
  });
  const pcm = await readFile(pcmPath);
  const totalSec = pcm.length / BYTES_PER_SEC;
  if (totalSec < MIN_SEGMENT_SEC) throw new Error('Tonspur zu kurz für eine Transkription.');
  onProgress?.(0.1);

  // 2) Sprech-Segmente bestimmen
  const segments = await detectSpeechSegments(inputPath, totalSec);
  onProgress?.(0.15);

  // 3) Segmentweise transkribieren → Cues
  const cues: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const [s, e] = segments[i]!;
    const startByte = Math.floor(s * BYTES_PER_SEC);
    const endByte = Math.min(pcm.length, Math.ceil(e * BYTES_PER_SEC));
    const slice = pcm.subarray(startByte, endByte);
    if (slice.length < BYTES_PER_SEC * MIN_SEGMENT_SEC) continue;
    const text = await transcribeSegment(host, port, lang, Buffer.from(slice));
    if (text) cues.push(`${formatVttTime(s)} --> ${formatVttTime(e)}\n${text}`);
    onProgress?.(0.15 + 0.8 * ((i + 1) / segments.length));
  }

  if (cues.length === 0) {
    throw new Error('Wyoming lieferte keinen Text (Sprache/Modell auf dem Server prüfen).');
  }
  const outPath = path.join(workDir, 'whisper-out.vtt');
  await writeFile(outPath, `WEBVTT\n\n${cues.join('\n\n')}\n`, 'utf8');
  onProgress?.(1);
  return outPath;
}
