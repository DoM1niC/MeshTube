import { spawnSync } from 'node:child_process';

// Phase-0-Gerüst: prüft nur die FFMPEG-Verfügbarkeit.
// Job-Polling, Token-Registrierung und Transcoding kommen in Phase 3.

function toolVersion(tool: string): string | null {
  const result = spawnSync(tool, ['-version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.split('\n')[0] ?? null;
}

console.log('MeshTube Runner (Phase-0-Gerüst)');

const ffmpeg = toolVersion('ffmpeg');
const ffprobe = toolVersion('ffprobe');

if (!ffmpeg || !ffprobe) {
  console.error('FEHLER: ffmpeg und ffprobe müssen installiert und im PATH sein.');
  process.exit(1);
}

console.log(`ffmpeg:  ${ffmpeg}`);
console.log(`ffprobe: ${ffprobe}`);
console.log('Bereit — Transcoding-Logik folgt in Phase 3.');
