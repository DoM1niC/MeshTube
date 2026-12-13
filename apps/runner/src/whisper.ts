// Transkription → WebVTT für Caption-Jobs. Gibt die Instanz einen KI-Server vor
// (Admin → Einstellungen → KI-Server, kommt mit dem Job), läuft sie darüber.
// Sonst drei Betriebsarten des Runners:
// - WHISPER_URL = tcp://…  : natives Wyoming-Protokoll (wyoming-whisper[-intel],
//   Port 10300) → siehe wyoming.ts.
// - WHISPER_URL = http(s)://: OpenAI-kompatible Transcriptions-API über HTTP
//   (api.openai.com, faster-whisper-server/speaches, whisper.cpp-Server) —
//   der Runner schickt nur die extrahierte Tonspur (16 kHz mono Opus).
// - sonst (leer): lokale openai-whisper-CLI (WHISPER_PATH, z. B. pip install
//   openai-whisper; Arch: pacman -S python-openai-whisper).
import { spawn } from 'node:child_process';
import { createReadStream, openAsBlob } from 'node:fs';
import { open, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AsrConfig } from '@meshtube/shared';
import { env } from './env.js';
import {
  cuesForChunk,
  cuesToVtt,
  LoudnessMeter,
  planChunks,
  SAMPLE_RATE,
  wavHeader,
  type Cue,
} from './segments.js';
import { transcribeViaWyoming } from './wyoming.js';

function runCommand(bin: string, args: string[], missingHint: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + String(chunk)).slice(-8000);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      reject(err.code === 'ENOENT' ? new Error(missingHint) : err);
    });
    child.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else
        reject(new Error(`${path.basename(bin)} beendete mit Code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/** Tonspur klein herausziehen (16 kHz mono Opus) — schont den Upload zum Whisper-Server. */
async function extractAudio(inputPath: string, audioPath: string): Promise<void> {
  await runCommand(
    env.FFMPEG_PATH,
    [
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      audioPath,
    ],
    `ffmpeg nicht gefunden (FFMPEG_PATH=${env.FFMPEG_PATH}).`,
  ).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not contain any stream|Output file .* streams/i.test(msg)) {
      throw new Error('Das Video hat keine Tonspur — Transkription nicht möglich.');
    }
    throw err;
  });
}

/** Ziel der HTTP-Erkennung: eigenes WHISPER_URL des Runners oder der KI-Server der Instanz. */
interface HttpTarget {
  /** vollständige Adresse von …/audio/transcriptions */
  endpoint: string;
  apiKey: string;
  model: string;
}

function httpTarget(asr: AsrConfig | null | undefined): HttpTarget | null {
  // Der KI-Server aus den Instanz-Einstellungen geht vor: Der Admin stellt ihn
  // an EINER Stelle um, ohne jeden Runner anzufassen.
  if (asr) {
    return {
      endpoint: `${asr.url.replace(/\/+$/, '')}/audio/transcriptions`,
      apiKey: asr.apiKey,
      model: asr.model,
    };
  }
  if (!/^https?:\/\//i.test(env.WHISPER_URL)) return null;
  const url = new URL(env.WHISPER_URL);
  // Nur Host angegeben → Standardpfad der OpenAI-API ergänzen
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/v1/audio/transcriptions';
  return { endpoint: url.toString(), apiKey: env.WHISPER_API_KEY, model: env.WHISPER_MODEL };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Eine Erkennungs-Anfrage; überlastete bzw. pausierte Server (429/502/503) werden abgewartet. */
async function postTranscription(target: HttpTarget, form: () => FormData): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(target.endpoint, {
      method: 'POST',
      headers: target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {},
      body: form(),
      // Transkription darf lange dauern — bewusst kein Timeout-Signal
    });
    if (![429, 502, 503].includes(res.status) || attempt >= 5) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    await res.body?.cancel();
    await sleep(
      Math.min(300, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 5 * 2 ** attempt) *
        1000,
    );
  }
}

// Server, die kein WebVTT liefern (nur Text): je Adresse einmal festgestellt,
// danach geht der Runner direkt in den Abschnitts-Modus.
const textOnlyServers = new Set<string>();

/**
 * HTTP-Modus: OpenAI-kompatibles POST …/audio/transcriptions. Zuerst mit
 * response_format=vtt (Whisper-Server liefern Zeitstempel mit); kennt der
 * Server das nicht, wird in Abschnitten erkannt (`transcribeInChunks`).
 */
async function transcribeViaHttp(
  target: HttpTarget,
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  if (textOnlyServers.has(target.endpoint)) {
    return transcribeInChunks(target, inputPath, workDir, lang, onProgress);
  }
  const audioPath = path.join(workDir, 'whisper-audio.ogg');
  await extractAudio(inputPath, audioPath);
  onProgress?.(0.15);

  const blob = await openAsBlob(audioPath);
  const res = await postTranscription(target, () => {
    const form = new FormData();
    form.set('file', blob, 'audio.ogg');
    if (target.model) form.set('model', target.model);
    form.set('language', lang);
    form.set('response_format', 'vtt');
    return form;
  });
  const host = new URL(target.endpoint).host;
  // 400/422 = Format unbekannt, 413 = Datei am Stück zu groß, 415 = Opus unbekannt
  if ([400, 413, 415, 422].includes(res.status)) {
    await res.body?.cancel();
    textOnlyServers.add(target.endpoint);
    return transcribeInChunks(target, inputPath, workDir, lang, onProgress);
  }
  if (!res.ok) {
    throw new Error(
      `Erkennungs-Server ${host} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
    );
  }
  const text = (await res.text()).trim();
  if (!text.startsWith('WEBVTT')) {
    textOnlyServers.add(target.endpoint);
    return transcribeInChunks(target, inputPath, workDir, lang, onProgress);
  }
  const outPath = path.join(workDir, 'whisper-out.vtt');
  await writeFile(outPath, `${text}\n`, 'utf8');
  return outPath;
}

/**
 * Erkennung in Abschnitten für Server ohne Zeitstempel (Qwen3-ASR u. a.): Die
 * Tonspur wird an Sprechpausen geteilt (segments.ts), jeder Abschnitt als WAV
 * erkannt, die Cue-Zeit ist die des Abschnitts. Nacheinander, nicht parallel:
 * Jeder Abschnitt bekommt das Ende des vorigen als Zusammenhang (`prompt`) —
 * Namen und Satzanfänge stimmen dann über die Schnittgrenze hinweg.
 */
async function transcribeInChunks(
  target: HttpTarget,
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const pcmPath = path.join(workDir, 'asr-audio.pcm');
  await runCommand(
    env.FFMPEG_PATH,
    ['-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', pcmPath],
    `ffmpeg nicht gefunden (FFMPEG_PATH=${env.FFMPEG_PATH}).`,
  ).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not contain any stream|Output file .* streams/i.test(msg)) {
      throw new Error('Das Video hat keine Tonspur — Transkription nicht möglich.');
    }
    throw err;
  });
  onProgress?.(0.05);

  // Lautstärke blockweise messen — eine Stunde Ton sind 115 MB, die nie ganz im Speicher liegen
  const meter = new LoudnessMeter();
  for await (const block of createReadStream(pcmPath, { highWaterMark: 1 << 20 })) {
    meter.push(block as Buffer);
  }
  const chunks = planChunks(meter.frames);
  if (chunks.length === 0) throw new Error('In der Tonspur ist keine Sprache zu erkennen.');
  onProgress?.(0.1);

  const host = new URL(target.endpoint).host;
  const cues: Cue[] = [];
  let context = '';
  const file = await open(pcmPath, 'r');
  try {
    for (const [i, chunk] of chunks.entries()) {
      const from = Math.floor(chunk.start * SAMPLE_RATE) * 2;
      const length = Math.floor(chunk.end * SAMPLE_RATE) * 2 - from;
      const pcm = Buffer.alloc(length);
      const { bytesRead } = await file.read(pcm, 0, length, from);
      const bytes = new Uint8Array(44 + bytesRead);
      bytes.set(wavHeader(bytesRead));
      bytes.set(pcm.subarray(0, bytesRead), 44);
      const wav = new Blob([bytes], { type: 'audio/wav' });
      const res = await postTranscription(target, () => {
        const form = new FormData();
        form.set('file', wav, 'audio.wav');
        if (target.model) form.set('model', target.model);
        form.set('language', lang);
        form.set('response_format', 'json');
        if (context) form.set('prompt', context);
        return form;
      });
      if (!res.ok) {
        throw new Error(
          `Erkennungs-Server ${host} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
        );
      }
      const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (text) {
        cues.push(...cuesForChunk(text, chunk.speechStart, chunk.speechEnd));
        context = text.slice(-200);
      }
      onProgress?.(0.1 + 0.9 * ((i + 1) / chunks.length));
    }
  } finally {
    await file.close();
  }
  if (cues.length === 0) {
    throw new Error('Der Erkennungs-Server lieferte keinen Text (Sprache und Modell prüfen).');
  }
  const outPath = path.join(workDir, 'whisper-out.vtt');
  await writeFile(outPath, cuesToVtt(cues), 'utf8');
  return outPath;
}

/** CLI-Modus: lokale openai-whisper-Installation. */
async function transcribeViaCli(
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const outDir = path.join(workDir, 'whisper-out');
  const args = [
    inputPath,
    '--model',
    env.WHISPER_MODEL,
    '--output_format',
    'vtt',
    '--output_dir',
    outDir,
    '--language',
    lang,
    '--task',
    'transcribe',
    // openai-whisper blendet die tqdm-Fortschrittsleiste NUR bei verbose=False
    // ein (dann auf stderr) — nötig, damit die NN%|-Regex überhaupt greift.
    '--verbose',
    'False',
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(env.WHISPER_PATH, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      const text = String(chunk);
      stderr = (stderr + text).slice(-8000);
      // tqdm-Zeilen wie " 42%|████… " → Fortschritt melden
      const match = /(\d{1,3})%\|/.exec(text);
      if (match && onProgress) onProgress(Math.min(100, Number(match[1])) / 100);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      reject(
        err.code === 'ENOENT'
          ? new Error(
              `Whisper nicht gefunden (WHISPER_PATH=${env.WHISPER_PATH}) — auf dem Runner installieren ("pip install openai-whisper") oder WHISPER_URL auf einen Whisper-Server setzen.`,
            )
          : err,
      );
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Whisper beendete mit Code ${code}: ${stderr.slice(-500)}`));
    });
  });
  const vtt = (await readdir(outDir)).find((f) => f.endsWith('.vtt'));
  if (!vtt) throw new Error('Whisper hat keine VTT-Datei erzeugt.');
  return path.join(outDir, vtt);
}

/**
 * Transkribiert die Eingabedatei nach WebVTT und liefert den Pfad der erzeugten
 * .vtt. onProgress bekommt 0–1 (CLI: tqdm-Fortschritt; HTTP: Meilensteine bzw.
 * Abschnitte). `asr` = Spracherkennung des KI-Servers aus den
 * Instanz-Einstellungen; ist sie gesetzt, geht sie vor dem eigenen Whisper.
 */
export function transcribeToVtt(
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
  asr?: AsrConfig | null,
): Promise<string> {
  // Erkenner erwarten einen Basissprachcode (ISO-639-1/2). Ein evtl. Region-Subtag
  // (z. B. "pt-br", "zh-hans") würde von der CLI (argparse choices) bzw. den
  // HTTP-Servern abgelehnt → hier den primären Subtag verwenden.
  const whisperLang = lang.split('-')[0]!;
  if (!asr && /^(tcp|wyoming):\/\//i.test(env.WHISPER_URL)) {
    return transcribeViaWyoming(inputPath, workDir, whisperLang, onProgress);
  }
  const target = httpTarget(asr);
  return target
    ? transcribeViaHttp(target, inputPath, workDir, whisperLang, onProgress)
    : transcribeViaCli(inputPath, workDir, whisperLang, onProgress);
}
