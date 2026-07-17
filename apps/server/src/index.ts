import { mkdirSync } from 'node:fs';
import { buildApp } from './app.js';
import { runMigrations } from './db/migrations.js';
import { env } from './env.js';

mkdirSync(env.MEDIA_DIR, { recursive: true });
await runMigrations();

const app = await buildApp();

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} empfangen — Server fährt herunter`);
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
