import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

for (const envPath of [path.resolve('.env'), path.resolve(process.cwd(), '../../.env')]) {
  try {
    process.loadEnvFile(envPath);
    break;
  } catch {
    // keine .env — echte Umgebung nutzen
  }
}

const envSchema = z.object({
  SERVER_URL: z.url().default('http://localhost:3000'),
  RUNNER_TOKEN: z.string().min(10, 'RUNNER_TOKEN fehlt (Admin-API: POST /api/v1/admin/runners)'),
  WORK_DIR: z.string().default(path.join(os.tmpdir(), 'meshtube-runner')),
  POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
  CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Runner-Konfiguration:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
