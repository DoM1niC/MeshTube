import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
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
          format?: { duration?: string };
          streams?: Array<{
            codec_type?: string;
            width?: number;
            height?: number;
            side_data_list?: Array<{ rotation?: number }>;
            tags?: { rotate?: string };
          }>;
        };
        const videoStream = data.streams?.find((s) => s.codec_type === 'video');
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
          hasAudio: data.streams?.some((s) => s.codec_type === 'audio') ?? false,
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

// Sequentielles HLS-Transcoding pro Qualitätsstufe; onProgress: 0–1 über alle Stufen.
export async function transcodeHls(
  inputPath: string,
  outDir: string,
  source: ProbeResult,
  onProgress: (fraction: number) => void,
): Promise<void> {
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
