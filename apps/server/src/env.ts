import path from 'node:path';
import { z } from 'zod';

// Repo-Root, damit relative Pfade unabhängig vom Aufruf-Verzeichnis funktionieren
// (gilt für den tsx-Betrieb; ein späterer dist-Build braucht eine eigene Lösung).
export const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');

for (const envPath of [path.join(repoRoot, '.env'), path.resolve('.env')]) {
  try {
    process.loadEnvFile(envPath);
    break;
  } catch {
    // keine .env an dieser Stelle — weiter probieren bzw. echte Umgebung nutzen
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.url().default('http://localhost:3000'),
  DATABASE_URL: z.string().default('file:./data/meshtube.db'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  MEDIA_DIR: z.string().default('./data/media'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Umgebungsvariablen:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

function resolveFileUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  const filePath = url.slice('file:'.length);
  return 'file:' + (path.isAbsolute(filePath) ? filePath : path.join(repoRoot, filePath));
}

export const env = {
  ...parsed.data,
  DATABASE_URL: resolveFileUrl(parsed.data.DATABASE_URL),
  MEDIA_DIR: path.isAbsolute(parsed.data.MEDIA_DIR)
    ? parsed.data.MEDIA_DIR
    : path.join(repoRoot, parsed.data.MEDIA_DIR),
};

export const isDev = env.NODE_ENV === 'development';
