import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TranscodeConfig } from '@meshtube/shared';
import { env } from './env.js';

// Binärpfade konfigurierbar (Default = Name im PATH) — nötig, wenn ffmpeg
// unter systemd o. Ä. nicht im PATH liegt (dann FFMPEG_PATH/FFPROBE_PATH setzen).
const FFMPEG = env.FFMPEG_PATH;
const FFPROBE = env.FFPROBE_PATH;

// Fallback, falls der Server (ältere Version) keine transcodeConfig mitschickt.
export const DEFAULT_TRANSCODE_CONFIG: TranscodeConfig = {
  crf: 23,
  preset: 'veryfast',
  ladder: [1080, 720, 480, 360],
  segmentSeconds: 4,
  audioBitrateKbps: 128,
  allowStreamCopy: true,
  shortMaxSeconds: 180,
};

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string | null;
  pixFmt: string | null;
  bitRate: number | null;
}

export function toolVersion(tool: string): string | null {
  const result = spawnSync(tool, ['-version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.split('\n')[0] ?? null;
}

// ── Hardware-Encoding (VAAPI) ────────────────────────────────────────
// Beim Start einmal ermittelt; null = Software (libx264).
let hwEncoder: { device: string } | null = null;

// Echter Mini-Test-Encode gegen das VAAPI-Device — nur wenn der wirklich
// durchläuft, ist h264_vaapi auf dieser Maschine nutzbar. Bei Fehlschlag wird
// der Grund (Device fehlt / ffmpeg-stderr) zurückgegeben, damit man ihn sieht.
// 256×256: viele Encoder haben ein Hardware-Minimum von 128–256 px pro Seite —
// ein zu kleiner Testframe (64×64) ließe den Check fälschlich scheitern.
function vaapiCheck(device: string): { ok: boolean; reason?: string } {
  if (!existsSync(device)) {
    return { ok: false, reason: `Device ${device} existiert nicht` };
  }
  const test = spawnSync(
    FFMPEG,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=0.2:size=256x256:rate=5',
      '-vaapi_device',
      device,
      '-vf',
      'format=nv12,hwupload,scale_vaapi=w=256:h=256',
      '-c:v',
      'h264_vaapi',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8', timeout: 20000 },
  );
  if (test.error) return { ok: false, reason: `ffmpeg nicht ausführbar: ${test.error.message}` };
  if (test.status !== 0) {
    const stderr = (test.stderr ?? '').trim().slice(-500);
    return { ok: false, reason: stderr || `ffmpeg Exit-Code ${test.status}` };
  }
  return { ok: true };
}

// Prüft, ob die GPU auch DECODEN kann (nicht nur encoden): erzeugt ein kurzes
// H.264-Sample und dekodiert es per -hwaccel vaapi wieder. Nur informativ fürs
// Start-Log — die eigentliche Absicherung ist der Laufzeit-Fallback pro Quelle
// (nicht jeder Codec ist hardware-dekodierbar). H.264 als Stellvertreter, weil
// es praktisch jede VAAPI-GPU dekodiert.
function vaapiDecodeCheck(device: string): { ok: boolean; reason?: string } {
  const tmp = path.join(tmpdir(), `mtr-hwdec-${process.pid}.mp4`);
  try {
    const enc = spawnSync(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=0.3:size=256x256:rate=10',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        tmp,
      ],
      { encoding: 'utf8', timeout: 20000 },
    );
    if (enc.status !== 0) return { ok: false, reason: 'Test-Encode der Prüfdatei schlug fehl' };
    const dec = spawnSync(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-hwaccel',
        'vaapi',
        '-hwaccel_device',
        device,
        '-hwaccel_output_format',
        'vaapi',
        '-i',
        tmp,
        '-vf',
        'scale_vaapi=w=128:h=128:format=nv12',
        '-c:v',
        'h264_vaapi',
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8', timeout: 20000 },
    );
    if (dec.status !== 0) {
      return {
        ok: false,
        reason: (dec.stderr ?? '').trim().slice(-300) || `ffmpeg Exit-Code ${dec.status}`,
      };
    }
    return { ok: true };
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* Aufräumfehler egal */
    }
  }
}

// Beim Runner-Start aufrufen. mode='vaapi' aktiviert HW-Encoding, wenn der
// Test-Encode klappt; sonst Warnung MIT Grund + Software-Fallback.
export function initHwaccel(mode: 'none' | 'vaapi', device: string): void {
  if (mode !== 'vaapi') {
    console.log('Hardware-Encoding: aus (Software libx264)');
    return;
  }
  const check = vaapiCheck(device);
  if (check.ok) {
    hwEncoder = { device };
    console.log(`Hardware-Encoding: VAAPI aktiv (h264_vaapi, ${device})`);
    // Hardware-DECODE zusätzlich prüfen (spart bei 4K/AV1/HEVC den teuren
    // Software-Decode, der sonst die CPU sättigt und pro Stufe Minuten kostet).
    const dec = vaapiDecodeCheck(device);
    if (dec.ok) {
      console.log('Hardware-Decode: VAAPI aktiv — Quellen werden auf der GPU dekodiert.');
    } else {
      console.log(
        `Hardware-Decode: beim Start nicht bestätigt — pro Video wird HW-Decode versucht, sonst Software-Decode.\n  Grund: ${dec.reason}`,
      );
    }
  } else {
    console.warn(
      `Hardware-Encoding: VAAPI nicht nutzbar (${device}) → Software-Fallback (libx264).\n  Grund: ${check.reason}`,
    );
  }
}

function run(
  cmd: string,
  args: string[],
  onProgressLine?: (line: string) => void,
  opts: { stallTimeoutMs?: number } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrTail = '';
    // Stall-Watchdog: Hardware-Encoder (v. a. VAAPI/Mesa) können ohne Fehler
    // einfrieren — der Prozess lebt, liefert aber nie wieder Ausgabe. Ohne
    // Abbruch stünde der ganze Runner für immer still. Jede stdout-/stderr-
    // Aktivität rüstet den Timer neu; -progress pipe:1 schreibt im gesunden
    // Lauf ~1×/s.
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const armStall = () => {
      if (!opts.stallTimeoutMs) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        child.kill('SIGKILL');
      }, opts.stallTimeoutMs);
    };
    armStall();
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
      armStall();
    });
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      armStall();
      if (!onProgressLine) return;
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) onProgressLine(line.trim());
    });
    child.on('error', (err) => {
      if (stallTimer) clearTimeout(stallTimer);
      reject(err);
    });
    child.on('close', (code) => {
      if (stallTimer) clearTimeout(stallTimer);
      if (stalled) {
        reject(
          new Error(
            `${cmd} hing ${Math.round((opts.stallTimeoutMs ?? 0) / 1000)} s ohne Ausgabe — abgebrochen: …${stderrTail.slice(-400)}`,
          ),
        );
      } else if (code === 0) resolve();
      else reject(new Error(`${cmd} Exit-Code ${code}: …${stderrTail.slice(-600)}`));
    });
  });
}

// Kein Lebenszeichen so lange = Encoder eingefroren (großzügig: auch langsame
// Software-Encodes schreiben den Fortschritt sekündlich).
const STALL_TIMEOUT_MS = 120_000;

export async function probe(inputPath: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      FFPROBE,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(
          new Error(`ffprobe Exit-Code ${code}: ${err.trim().slice(-500) || '(keine Ausgabe)'}`),
        );
      }
      try {
        const data = JSON.parse(out) as {
          format?: { duration?: string; bit_rate?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            pix_fmt?: string;
            width?: number;
            height?: number;
            side_data_list?: Array<{ rotation?: number }>;
            tags?: { rotate?: string };
          }>;
        };
        const videoStream = data.streams?.find((s) => s.codec_type === 'video');
        const audioStream = data.streams?.find((s) => s.codec_type === 'audio');
        if (!videoStream?.width || !videoStream.height) {
          return reject(new Error('Kein Video-Stream gefunden'));
        }
        // Rotation berücksichtigen (Handy-Videos): 90/270 → Breite und Höhe tauschen
        const rotation = Math.abs(
          videoStream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
            Number(videoStream.tags?.rotate ?? 0),
        );
        const swap = rotation % 180 === 90;
        resolve({
          durationSeconds: Number(data.format?.duration ?? 0),
          width: swap ? videoStream.height : videoStream.width,
          height: swap ? videoStream.width : videoStream.height,
          hasAudio: audioStream !== undefined,
          videoCodec: videoStream.codec_name ?? 'unknown',
          audioCodec: audioStream?.codec_name ?? null,
          pixFmt: videoStream.pix_fmt ?? null,
          bitRate: data.format?.bit_rate ? Number(data.format.bit_rate) : null,
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

// Bekannte Bandbreiten-Richtwerte je Höhe; unbekannte Stufen grob über die
// Pixelzahl geschätzt (~ Höhe² · Faktor), damit beliebige Ladder funktionieren.
const BANDWIDTH: Record<number, number> = {
  2160: 16_000_000,
  1440: 9_000_000,
  1080: 5_500_000,
  720: 3_200_000,
  480: 1_600_000,
  360: 900_000,
  240: 500_000,
};

function bandwidthFor(height: number): number {
  return BANDWIDTH[height] ?? Math.max(300_000, Math.round(height * height * 4.7));
}

function even(n: number): number {
  return 2 * Math.floor(n / 2);
}

export function ladderFor(sourceHeight: number, ladder: number[]): number[] {
  const rungs = ladder.filter((h) => h <= sourceHeight).sort((a, b) => b - a);
  return rungs.length > 0 ? rungs : [Math.max(2, even(sourceHeight))];
}

// Browser-kompatible Codecs müssen NICHT neu encodiert werden — dann reicht
// ein schneller Remux nach HLS (Stream-Copy). Nur H.265/VP9/AV1 & Co. werden
// konvertiert. Kann per Einstellung deaktiviert werden (immer neu codieren).
// Mobile-Hardware-Decoder unterstützen H.264 meist nur bis ~1920×1088. Größere/höhere
// Frames (v. a. Portrait-1080p = 1080×1920) dürfen NICHT nur remuxt werden — sonst
// decodiert das Gerät den ersten Frame und bricht ab („1 Frame, dann Schluss"). Solche
// Quellen laufen durch die volle Ladder und werden auf mobil-taugliche Höhe skaliert.
const MOBILE_MAX_WIDTH = 1920;
const MOBILE_MAX_HEIGHT = 1088;

export function canStreamCopy(source: ProbeResult, allowStreamCopy: boolean): boolean {
  if (!allowStreamCopy) return false;
  // Nur 8-bit yuv420 (10-bit/High-10 wie yuv420p10le scheitert auf Mobile-Decodern)
  const videoOk =
    source.videoCodec === 'h264' && (source.pixFmt === null || /^yuvj?420p$/.test(source.pixFmt));
  const audioOk = !source.hasAudio || source.audioCodec === 'aac';
  // Orientierungsneutral (min/max statt width/height): ein 720×1280-Hochformat-
  // Short ist dieselbe Decoder-Last wie 1280×720 — die reine Höhen-Prüfung
  // schickte Portrait-Videos fälschlich ins volle Transcoding.
  const sizeOk =
    Math.max(source.width, source.height) <= MOBILE_MAX_WIDTH &&
    Math.min(source.width, source.height) <= MOBILE_MAX_HEIGHT;
  return videoOk && audioOk && sizeOk;
}

// Schneller Remux (Stream-Copy) in eine einzelne HLS-Qualitätsstufe
async function remuxToHls(
  inputPath: string,
  outDir: string,
  source: ProbeResult,
  config: TranscodeConfig,
  onProgress: (fraction: number) => void,
): Promise<void> {
  const height = even(source.height);
  const rungDir = path.join(outDir, 'hls', `${height}p`);
  await mkdir(rungDir, { recursive: true });
  await run(
    FFMPEG,
    [
      '-y',
      '-i',
      inputPath,
      '-c:v',
      'copy',
      ...(source.hasAudio ? ['-c:a', 'copy'] : ['-an']),
      '-hls_time',
      String(config.segmentSeconds),
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      path.join(rungDir, 'seg_%04d.ts'),
      '-progress',
      'pipe:1',
      '-nostats',
      path.join(rungDir, 'index.m3u8'),
    ],
    (line) => {
      if (line.startsWith('out_time_us=') && source.durationSeconds > 0) {
        const us = Number(line.slice('out_time_us='.length));
        onProgress(Math.min(1, us / (source.durationSeconds * 1_000_000)));
      }
    },
    { stallTimeoutMs: STALL_TIMEOUT_MS },
  );
  const bandwidth = source.bitRate ?? bandwidthFor(height);
  await writeFile(
    path.join(outDir, 'hls', 'master.m3u8'),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${even(source.width)}x${height}`,
      `${height}p/index.m3u8`,
      '',
    ].join('\n'),
  );
}

// Sequentielles HLS-Transcoding pro Qualitätsstufe; onProgress: 0–1 über alle Stufen.
export async function transcodeHls(
  inputPath: string,
  outDir: string,
  source: ProbeResult,
  config: TranscodeConfig,
  onProgress: (fraction: number) => void,
  isShort = false,
): Promise<void> {
  if (canStreamCopy(source, config.allowStreamCopy)) {
    console.log(
      `  Codec kompatibel (${source.videoCodec}/${source.audioCodec ?? 'kein Audio'}) → Remux ohne Neucodierung`,
    );
    return remuxToHls(inputPath, outDir, source, config, onProgress);
  }
  console.log(
    `  Codec inkompatibel (${source.videoCodec}/${source.audioCodec ?? 'kein Audio'}) → Transcoding` +
      ` (${hwEncoder ? `VAAPI h264, QP ${config.crf}` : `libx264 CRF ${config.crf}, Preset ${config.preset}`})`,
  );
  // Shorts brauchen keine Adaptive-Ladder — kurz, fast nur mobil geschaut. Nur
  // EINE Stufe (Quellauflösung, gedeckelt durch die Ladder) statt 1080/720/480/360
  // spart die Mehrfach-Encodes (und umgeht Rung-Stalls). Kompatible Codecs sind
  // oben schon per Stream-Copy remuxt; hier landet nur, was neu codiert werden muss.
  const rungs = isShort
    ? ladderFor(source.height, config.ladder).slice(0, 1)
    : ladderFor(source.height, config.ladder);
  const aspect = source.width / source.height;
  // VAAPI-Decode-Modus dieses Videos: erst Hardware-Decode versuchen; scheitert
  // er beim ersten Rung (GPU kann den Quell-Codec nicht dekodieren), dauerhaft
  // auf Software-Decode ('upload') herabstufen — so kostet der Fehlversuch nur
  // einmal Zeit statt bei jeder Qualitätsstufe erneut.
  //
  // AUSNAHME AV1: Der VAAPI-AV1-Decoder friert auf mehreren AMD/Mesa-Ständen
  // ein (Prozess lebt, out_time steht z. B. bei 27 %; die 120-s-Stall-Erkennung
  // greift nur unzuverlässig, weil ffmpeg dabei weiter Ausgabe schreibt). Für
  // AV1 daher gar nicht erst den GPU-Decode versuchen, sondern direkt
  // Software-Decode (dav1d, schnell & robust) + GPU-Encode.
  let vaapiDecode: 'hw' | 'upload' = source.videoCodec === 'av1' ? 'upload' : 'hw';

  for (const [index, height] of rungs.entries()) {
    const rungDir = path.join(outDir, 'hls', `${height}p`);
    await mkdir(rungDir, { recursive: true });
    // Video-Encoder: VAAPI (Hardware) oder libx264 (Software). VAAPI decodiert
    // in Software, lädt die Frames aufs Gerät (hwupload) und skaliert + encodet
    // auf der GPU; QP entspricht grob dem CRF (andere Skala, ähnliche Wirkung).
    // -bf 0: B-Frames triggern auf manchen AMD/Mesa-Ständen (VCN) einen
    // Encoder-Freeze ohne Fehlermeldung — der Kompressionsverlust ist klein.
    const width = even(Math.round(height * aspect));
    // Encode-Strategien (Reihenfolge des Fallbacks):
    //  'hw'     — voller GPU-Pfad: Hardware-DECODE (-hwaccel vaapi) + GPU-Scale
    //             + h264_vaapi. Bei hochauflösenden Quellen (4K) und teuren
    //             Codecs (AV1/HEVC/VP9) entfällt der Software-Decode, der sonst
    //             die CPU sättigt und pro Stufe Minuten kostet.
    //  'upload' — Software-Decode → hwupload → GPU-Scale/Encode. Greift, wenn die
    //             GPU den Quell-Codec nicht dekodieren kann.
    //  'sw'     — reiner libx264-Software-Pfad (kein VAAPI verfügbar/nutzbar).
    // :format=nv12 im GPU-Scale erzwingt 8-bit — 10-bit-HDR-Quellen (Drohnen,
    // moderne Handys) würden als High-10 sonst auf Mobile-Decodern scheitern.
    // -bf 0: B-Frames frieren manche AMD/Mesa-VCN-Stände ohne Fehler ein.
    const buildArgs = (mode: 'hw' | 'upload' | 'sw'): string[] => {
      let videoArgs: string[];
      if (mode === 'hw') {
        videoArgs = [
          '-hwaccel',
          'vaapi',
          '-hwaccel_device',
          hwEncoder!.device,
          '-hwaccel_output_format',
          'vaapi',
          '-i',
          inputPath,
          '-vf',
          `scale_vaapi=w=${width}:h=${height}:format=nv12`,
          '-c:v',
          'h264_vaapi',
          '-rc_mode',
          'CQP',
          '-qp',
          String(config.crf),
          '-profile:v',
          'high',
          '-bf',
          '0',
        ];
      } else if (mode === 'upload') {
        videoArgs = [
          '-vaapi_device',
          hwEncoder!.device,
          '-i',
          inputPath,
          '-vf',
          `format=nv12,hwupload,scale_vaapi=w=${width}:h=${height}`,
          '-c:v',
          'h264_vaapi',
          '-rc_mode',
          'CQP',
          '-qp',
          String(config.crf),
          '-profile:v',
          'high',
          '-bf',
          '0',
        ];
      } else {
        videoArgs = [
          '-i',
          inputPath,
          '-vf',
          `scale=-2:${height}`,
          '-c:v',
          'libx264',
          '-crf',
          String(config.crf),
          '-preset',
          config.preset,
          '-profile:v',
          'high',
          '-pix_fmt',
          'yuv420p',
        ];
      }
      return [
        '-y',
        ...videoArgs,
        ...(source.hasAudio ? ['-c:a', 'aac', '-b:a', `${config.audioBitrateKbps}k`] : ['-an']),
        '-hls_time',
        String(config.segmentSeconds),
        '-hls_playlist_type',
        'vod',
        '-hls_segment_filename',
        path.join(rungDir, 'seg_%04d.ts'),
        '-progress',
        'pipe:1',
        '-nostats',
        path.join(rungDir, 'index.m3u8'),
      ];
    };
    const encode = (mode: 'hw' | 'upload' | 'sw') =>
      run(
        FFMPEG,
        buildArgs(mode),
        (line) => {
          if (line.startsWith('out_time_us=') && source.durationSeconds > 0) {
            const us = Number(line.slice('out_time_us='.length));
            const rungFraction = Math.min(1, us / (source.durationSeconds * 1_000_000));
            onProgress((index + rungFraction) / rungs.length);
          }
        },
        { stallTimeoutMs: STALL_TIMEOUT_MS },
      );
    if (hwEncoder) {
      try {
        await encode(vaapiDecode);
      } catch (err) {
        const reason = (err as Error).message.slice(0, 300);
        if (vaapiDecode === 'hw') {
          // Hardware-Decode scheiterte/hing (Codec nicht GPU-dekodierbar o. Ä.)
          // → Software-Decode + GPU-Encode, für die restlichen Stufen beibehalten.
          console.warn(
            `  VAAPI Hardware-Decode fehlgeschlagen → Software-Decode + GPU-Encode.\n  Grund: ${reason}`,
          );
          vaapiDecode = 'upload';
          try {
            await encode('upload');
          } catch (err2) {
            console.warn(
              `  VAAPI-Encode fehlgeschlagen → libx264-Fallback; Hardware-Encoding für diese Sitzung deaktiviert.\n  Grund: ${(err2 as Error).message.slice(0, 300)}`,
            );
            hwEncoder = null;
            await encode('sw');
          }
        } else {
          // Software-Decode + GPU-Encode scheiterte → reiner libx264-Pfad, VAAPI
          // bleibt für den Rest der Runner-Sitzung aus.
          console.warn(
            `  VAAPI-Encode fehlgeschlagen → libx264-Fallback; Hardware-Encoding für diese Sitzung deaktiviert.\n  Grund: ${reason}`,
          );
          hwEncoder = null;
          await encode('sw');
        }
      }
    } else {
      await encode('sw');
    }
    onProgress((index + 1) / rungs.length);
  }

  // Master-Playlist manuell schreiben
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const height of rungs) {
    const width = even(Math.round(height * aspect));
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidthFor(height)},RESOLUTION=${width}x${height}`,
      `${height}p/index.m3u8`,
    );
  }
  await writeFile(path.join(outDir, 'hls', 'master.m3u8'), lines.join('\n') + '\n');
}

// 3 Thumbnail-Kandidaten + animiertes Hover-Preview (WebP)
export async function generateThumbnails(
  inputPath: string,
  outDir: string,
  durationSeconds: number,
): Promise<void> {
  const thumbsDir = path.join(outDir, 'thumbs');
  await mkdir(thumbsDir, { recursive: true });
  const positions = [0.1, 0.33, 0.66];
  for (const [index, fraction] of positions.entries()) {
    const seek = Math.max(0, durationSeconds * fraction);
    await run(FFMPEG, [
      '-y',
      '-ss',
      seek.toFixed(2),
      '-i',
      inputPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=1280:-2',
      '-quality',
      '85',
      path.join(thumbsDir, `thumb-${index + 1}.webp`),
    ]);
  }
  // kurzes animiertes Preview
  const previewStart = Math.max(0, durationSeconds * 0.1);
  const previewLength = Math.min(3, Math.max(1, durationSeconds));
  await run(FFMPEG, [
    '-y',
    '-ss',
    previewStart.toFixed(2),
    '-t',
    previewLength.toFixed(2),
    '-i',
    inputPath,
    '-vf',
    'fps=8,scale=320:-2',
    '-loop',
    '0',
    '-quality',
    '70',
    path.join(thumbsDir, 'preview.webp'),
  ]);
}

// ── Vorschaubilder beim Spulen ───────────────────────────────────────
// EIN Bildstreifen mit bis zu 100 Kacheln (160 px breit, Höhe nach Format),
// zeilenweise zu je 10. Kachel i zeigt etwa Sekunde i·interval. Gelesen werden
// nur Keyframes (-skip_frame nokey): Für ein Vorschaubild genügt das, und es
// spart bei langen Videos den Löwenanteil der Dekodierarbeit. Der Dateiname
// trägt einen Zeitstempel – Medien werden als unveränderlich gecacht, ein neuer
// Streifen (Schnitt, Nachrüstung) braucht deshalb einen neuen Namen.
//
// tpad verlängert das letzte Keyframe bis übers Ende: Der fps-Filter liefert nur
// Bilder bis zum letzten gelesenen Frame, und das letzte Keyframe liegt oft
// Sekunden vor dem Ende (gemessen: 204,4 s von 210 s → 97 von 100 Kacheln, die
// letzten drei schwarz – genau dort, wohin man zum Ende spult). Bei nur einem
// Keyframe scheiterte ffmpeg ohne das ganz. Kostet nichts: Die Klone sind
// Referenzen, und mit `-frames:v 1` endet der Lauf, sobald das Raster voll ist.

export interface StoryboardResult {
  /** relativ zu videos/<id>/ */
  path: string;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  count: number;
  intervalSeconds: number;
}

const STORYBOARD_MAX_TILES = 100;
const STORYBOARD_MIN_INTERVAL_S = 2;
const STORYBOARD_TILE_WIDTH = 160;
const STORYBOARD_COLUMNS = 10;

export async function generateStoryboard(
  inputPath: string,
  outDir: string,
  info: Pick<ProbeResult, 'durationSeconds' | 'width' | 'height'>,
): Promise<StoryboardResult | null> {
  const duration = info.durationSeconds;
  if (!(duration > 0) || !(info.width > 0) || !(info.height > 0)) return null;
  const count = Math.max(
    1,
    Math.min(STORYBOARD_MAX_TILES, Math.floor(duration / STORYBOARD_MIN_INTERVAL_S)),
  );
  const intervalSeconds = duration / count;
  const tileWidth = STORYBOARD_TILE_WIDTH;
  const tileHeight = Math.min(
    640,
    Math.max(16, even(Math.round((tileWidth * info.height) / info.width))),
  );
  const columns = Math.min(STORYBOARD_COLUMNS, count);
  const rows = Math.ceil(count / columns);
  const rel = `thumbs/storyboard-${Date.now()}.jpg`;
  await mkdir(path.join(outDir, 'thumbs'), { recursive: true });
  await run(FFMPEG, [
    '-y',
    '-skip_frame',
    'nokey',
    '-i',
    inputPath,
    '-an',
    '-sn',
    '-vf',
    `tpad=stop_mode=clone:stop_duration=${Math.ceil(duration)},fps=${(1 / intervalSeconds).toFixed(6)},` +
      `scale=${tileWidth}:${tileHeight},tile=${columns}x${rows}`,
    '-frames:v',
    '1',
    '-q:v',
    '5',
    path.join(outDir, rel),
  ]);
  return {
    path: rel,
    tileWidth,
    tileHeight,
    columns,
    rows,
    count,
    intervalSeconds: Math.round(intervalSeconds * 1000) / 1000,
  };
}

// ── Schnitt (Studio-Editor) ──────────────────────────────────────────
// Schneidet [start, end] aus dem Original; bei 'clip' zusätzlich 9:16-Crop
// (cropX 0..1 = horizontale Position des Ausschnitts). Das Ergebnis wird als
// NEUES Original hochgeladen und durchläuft danach die normale HLS-Pipeline —
// deshalb Re-Encode in hoher Qualität (CRF 16) statt Stream-Copy: nur so sind
// die Schnittpunkte framegenau (Copy kann nur an Keyframes trennen).
export async function cutVideo(
  inputPath: string,
  outputPath: string,
  spec: { kind: 'trim' | 'clip'; startSeconds: number; endSeconds: number; cropX?: number },
  source: ProbeResult,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const duration = Math.max(0.1, spec.endSeconds - spec.startSeconds);
  const args = [
    '-hide_banner',
    '-y',
    '-ss',
    spec.startSeconds.toFixed(3),
    '-to',
    spec.endSeconds.toFixed(3),
    '-i',
    inputPath,
  ];
  if (spec.kind === 'clip') {
    // 9:16-Ausschnitt: volle Höhe, Breite = min(ih*9/16, iw); cropX schiebt das
    // Fenster horizontal (0 = links, 1 = rechts). Gerade Kantenlängen erzwingen.
    const cropX = Math.max(0, Math.min(1, spec.cropX ?? 0.5));
    args.push(
      '-vf',
      `crop='min(iw,floor(ih*9/32)*2)':ih:'(iw-min(iw,floor(ih*9/32)*2))*${cropX.toFixed(4)}':0`,
    );
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p');
  if (source.hasAudio) {
    args.push('-c:a', 'aac', '-b:a', '192k');
  } else {
    args.push('-an');
  }
  args.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', outputPath);

  await run(env.FFMPEG_PATH, args, (line) => {
    if (onProgress && line.startsWith('out_time_ms=')) {
      const outMs = Number(line.slice('out_time_ms='.length)) / 1000;
      if (Number.isFinite(outMs)) onProgress(Math.min(1, outMs / 1000 / duration));
    }
  });
}
