// Whisper-Transkription → WebVTT für Caption-Jobs. Drei Betriebsarten:
// - WHISPER_URL = tcp://…  : natives Wyoming-Protokoll (wyoming-whisper[-intel],
//   Port 10300) → siehe wyoming.ts.
// - WHISPER_URL = http(s)://: OpenAI-kompatible Transcriptions-API über HTTP
//   (api.openai.com, faster-whisper-server/speaches, whisper.cpp-Server) —
//   der Runner schickt nur die extrahierte Tonspur (16 kHz mono Opus).
// - sonst (leer): lokale openai-whisper-CLI (WHISPER_PATH, z. B. pip install
//   openai-whisper; Arch: pacman -S python-openai-whisper).
import { spawn } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from './env.js';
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

/** HTTP-Modus: OpenAI-kompatibles POST /v1/audio/transcriptions (response_format=vtt). */
async function transcribeViaHttp(
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const audioPath = path.join(workDir, 'whisper-audio.ogg');
  await extractAudio(inputPath, audioPath);
  onProgress?.(0.15);

  const url = new URL(env.WHISPER_URL);
  // Nur Host angegeben → Standardpfad der OpenAI-API ergänzen
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/v1/audio/transcriptions';
  const form = new FormData();
  form.set('file', await openAsBlob(audioPath), 'audio.ogg');
  if (env.WHISPER_MODEL) form.set('model', env.WHISPER_MODEL);
  form.set('language', lang);
  form.set('response_format', 'vtt');

  const res = await fetch(url, {
    method: 'POST',
    headers: env.WHISPER_API_KEY ? { authorization: `Bearer ${env.WHISPER_API_KEY}` } : {},
    body: form,
    // Transkription darf lange dauern — bewusst kein Timeout-Signal
  });
  if (!res.ok) {
    throw new Error(
      `Whisper-Server ${url.host} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`,
    );
  }
  const text = (await res.text()).trim();
  if (!text.startsWith('WEBVTT')) {
    throw new Error(
      `Whisper-Server lieferte kein WebVTT (response_format=vtt wird nicht unterstützt?): ${text.slice(0, 120)}`,
    );
  }
  const outPath = path.join(workDir, 'whisper-out.vtt');
  await writeFile(outPath, `${text}\n`, 'utf8');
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
 * .vtt. onProgress bekommt 0–1 (CLI: tqdm-Fortschritt; HTTP: nur Meilensteine).
 */
export function transcribeToVtt(
  inputPath: string,
  workDir: string,
  lang: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  // Whisper erwartet einen Basissprachcode (ISO-639-1/2). Ein evtl. Region-Subtag
  // (z. B. "pt-br", "zh-hans") würde von der CLI (argparse choices) bzw. den
  // HTTP-Servern abgelehnt → hier den primären Subtag verwenden.
  const whisperLang = lang.split('-')[0]!;
  if (/^(tcp|wyoming):\/\//i.test(env.WHISPER_URL)) {
    return transcribeViaWyoming(inputPath, workDir, whisperLang, onProgress);
  }
  return env.WHISPER_URL
    ? transcribeViaHttp(inputPath, workDir, whisperLang, onProgress)
    : transcribeViaCli(inputPath, workDir, whisperLang, onProgress);
}
