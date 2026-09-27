import { mkdirSync } from 'node:fs';
import { buildApp } from './app.js';
import { closeDatabase } from './db/index.js';
import { runMigrations } from './db/migrations.js';
import { env } from './env.js';

mkdirSync(env.MEDIA_DIR, { recursive: true });
await runMigrations();

const { backfillSearchIndex } = await import('./services/search.js');
const backfilled = await backfillSearchIndex();

const app = await buildApp();
if (backfilled > 0) {
  app.log.info({ backfilled }, 'Such-Index: fehlende Videos nachindexiert');
}

// Kontingente: Bestandsvideos ohne erfasste Größe nachverbuchen (asynchron,
// I/O-lastig — darf den Start nicht blockieren).
const { backfillVideoStorage } = await import('./services/quota.js');
void backfillVideoStorage().catch((err) => app.log.warn(err, 'Kontingent-Backfill fehlgeschlagen'));

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} empfangen — Server fährt herunter`);
  await app.close();
  // Zuletzt die Datenbank: WAL zurückschreiben und schließen — eine Kopie der
  // Datei danach ist vollständig (docs/backup.md)
  await closeDatabase();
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
