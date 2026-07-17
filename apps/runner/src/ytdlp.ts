import { spawn, spawnSync } from 'node:child_process';

export interface ImportMetadata {
  title?: string;
  description?: string;
  tags: string[];
}

export function ytDlpAvailable(): string | null {
  const result = spawnSync('yt-dlp', ['--version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim();
}

function runYtDlp(args: string[], collectStdout = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderrTail = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (collectStdout) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-1500);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`yt-dlp Exit-Code ${code}: …${stderrTail.slice(-500)}`));
    });
  });
}

export async function fetchImportMetadata(url: string): Promise<ImportMetadata> {
  const json = await runYtDlp(
    ['--dump-single-json', '--no-playlist', '--skip-download', url],
    true,
  );
  const data = JSON.parse(json) as {
    title?: string;
    description?: string;
    tags?: string[];
    categories?: string[];
  };
  return {
    title: data.title,
    description: data.description,
    tags: [...(data.tags ?? []), ...(data.categories ?? [])].slice(0, 10),
  };
}

// Lädt das Video als MP4 (max. 1080p) nach destPath.
export async function downloadImport(url: string, destPath: string): Promise<void> {
  await runYtDlp([
    '--no-playlist',
    '-f',
    'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b',
    '--merge-output-format',
    'mp4',
    '--recode-video',
    'mp4',
    '-o',
    destPath,
    url,
  ]);
}
