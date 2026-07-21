import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

// Repo-Root cwd-unabhängig bestimmen (wie im Server), damit die .env auch
// gefunden wird, wenn der Runner NICHT aus apps/runner gestartet wird.
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
for (const envPath of [
  path.join(repoRoot, '.env'),
  path.resolve('.env'),
  path.resolve(process.cwd(), '../../.env'),
]) {
  try {
    process.loadEnvFile(envPath);
    break;
  } catch {
    // an dieser Stelle keine .env — nächsten Pfad bzw. echte Umgebung nutzen
  }
}

const envSchema = z.object({
  SERVER_URL: z.url().default('http://localhost:3000'),
  RUNNER_TOKEN: z.string().min(10, 'RUNNER_TOKEN fehlt (Admin-API: POST /api/v1/admin/runners)'),
  WORK_DIR: z.string().default(path.join(os.tmpdir(), 'meshtube-runner')),
  POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
  CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  // Hardware-Encoding beim Transcoding. 'vaapi' nutzt h264_vaapi (Intel/AMD auf
  // Linux); bei fehlendem Device / nicht nutzbarem VAAPI automatisch libx264.
  HWACCEL: z.enum(['none', 'vaapi']).default('none'),
  VAAPI_DEVICE: z.string().default('/dev/dri/renderD128'),
  // Binärpfade: Default = Name im PATH; bei systemd o. Ä. (minimaler PATH) hier
  // den absoluten Pfad setzen (z. B. FFMPEG_PATH=/usr/bin/ffmpeg).
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  YTDLP_PATH: z.string().default('yt-dlp'),
  // Whisper (nur für Untertitel-Jobs nötig). Drei Modi je nach WHISPER_URL:
  //  - tcp://host:10300      → natives Wyoming-Protokoll (wyoming-whisper[-intel]);
  //    das Modell wird auf dem Wyoming-Server gewählt, WHISPER_MODEL wird ignoriert.
  //  - http(s)://host[:port] → OpenAI-kompatibler Server (faster-whisper-server,
  //    speaches, whisper.cpp-Server, api.openai.com); ohne Pfad wird
  //    /v1/audio/transcriptions ergänzt, WHISPER_MODEL geht ins model-Feld.
  //  - leer                  → lokale openai-whisper-CLI (WHISPER_PATH, WHISPER_MODEL).
  WHISPER_PATH: z.string().default('whisper'),
  WHISPER_MODEL: z.string().default('base'),
  WHISPER_URL: z
    .union([z.url(), z.literal('')])
    .default('')
    .refine((u) => u === '' || /^(https?|tcp|wyoming):\/\//i.test(u), {
      message:
        'WHISPER_URL muss http(s):// (OpenAI-kompatibel) oder tcp:// (Wyoming) sein — leer lassen für die lokale whisper-CLI.',
    }),
  WHISPER_API_KEY: z.string().default(''),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Runner-Konfiguration:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
