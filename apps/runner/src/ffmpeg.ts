import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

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

function run(cmd: string, args: string[], onProgressLine?: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrTail = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
    });
    if (onProgressLine) {
      let buffer = '';
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) onProgressLine(line.trim());
      });
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} Exit-Code ${code}: …${stderrTail.slice(-600)}`));
    });
  });
}

export async function probe(inputPath: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffprobe Exit-Code ${code}`));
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

const LADDER = [1080, 720, 480, 360];
const BANDWIDTH: Record<number, number> = {
  1080: 5_500_000,
  720: 3_200_000,
  480: 1_600_000,
  360: 900_000,
};

function even(n: number): number {
  return 2 * Math.floor(n / 2);
}

export function ladderFor(sourceHeight: number): number[] {
  const rungs = LADDER.filter((h) => h <= sourceHeight);
  return rungs.length > 0 ? rungs : [Math.max(2, even(sourceHeight))];
}

// Browser-kompatible Codecs müssen NICHT neu encodiert werden — dann reicht
// ein schneller Remux nach HLS (Stream-Copy). Nur H.265/VP9/AV1 & Co. werden
// konvertiert.
export function canStreamCopy(source: ProbeResult): boolean {
  const videoOk =
    source.videoCodec === 'h264' && (source.pixFmt === null || source.pixFmt.startsWith('yuv420'));
  const audioOk = !source.hasAudio || source.audioCodec === 'aac';
  return videoOk && audioOk;
}

// Schneller Remux (Stream-Copy) in eine einzelne HLS-Qualitätsstufe
async function remuxToHls(
  inputPath: string,
  outDir: string,
  source: ProbeResult,
  onProgress: (fraction: number) => void,
): Promise<void> {
  const height = even(source.height);
  const rungDir = path.join(outDir, 'hls', `${height}p`);
  await mkdir(rungDir, { recursive: true });
  await run(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputPath,
      '-c:v',
      'copy',
      ...(source.hasAudio ? ['-c:a', 'copy'] : ['-an']),
      '-hls_time',
      '4',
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
  );
  const bandwidth = source.bitRate ?? BANDWIDTH[height] ?? 3_000_000;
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
  onProgress: (fraction: number) => void,
): Promise<void> {
  if (canStreamCopy(source)) {
    console.log(
      `  Codec kompatibel (${source.videoCodec}/${source.audioCodec ?? 'kein Audio'}) → Remux ohne Neucodierung`,
    );
    return remuxToHls(inputPath, outDir, source, onProgress);
  }
  console.log(
    `  Codec inkompatibel (${source.videoCodec}/${source.audioCodec ?? 'kein Audio'}) → Transcoding`,
  );
  const rungs = ladderFor(source.height);
  const aspect = source.width / source.height;

  for (const [index, height] of rungs.entries()) {
    const rungDir = path.join(outDir, 'hls', `${height}p`);
    await mkdir(rungDir, { recursive: true });
    const args = [
      '-y',
      '-i',
      inputPath,
      '-vf',
      `scale=-2:${height}`,
      '-c:v',
      'libx264',
      '-crf',
      '23',
      '-preset',
      'veryfast',
      '-profile:v',
      'high',
      '-pix_fmt',
      'yuv420p',
      ...(source.hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']),
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      path.join(rungDir, 'seg_%04d.ts'),
      '-progress',
      'pipe:1',
      '-nostats',
      path.join(rungDir, 'index.m3u8'),
    ];
    await run('ffmpeg', args, (line) => {
      if (line.startsWith('out_time_us=') && source.durationSeconds > 0) {
        const us = Number(line.slice('out_time_us='.length));
        const rungFraction = Math.min(1, us / (source.durationSeconds * 1_000_000));
        onProgress((index + rungFraction) / rungs.length);
      }
    });
    onProgress((index + 1) / rungs.length);
  }

  // Master-Playlist manuell schreiben
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const height of rungs) {
    const width = even(Math.round(height * aspect));
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${BANDWIDTH[height] ?? 1_200_000},RESOLUTION=${width}x${height}`,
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
    await run('ffmpeg', [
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
  await run('ffmpeg', [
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
