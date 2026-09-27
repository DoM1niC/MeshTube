import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

// Muss VOR dem Import von env.ts/app.ts laufen — deshalb dynamische Imports.
export async function createTestApp(): Promise<FastifyInstance> {
  const id = randomUUID();
  const dbFile = path.join(os.tmpdir(), `meshtube-test-${id}.db`);
  const mediaDir = path.join(os.tmpdir(), `meshtube-test-media-${id}`);
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = `file:${dbFile}`;
  process.env.MEDIA_DIR = mediaDir;
  process.env.APP_SECRET = 'test-secret-nur-fuer-tests-123456';

  const { runMigrations } = await import('../src/db/migrations.js');
  await runMigrations();
  const { buildApp } = await import('../src/app.js');
  const app = await buildApp();
  // Wegwerf-Daten wieder entfernen: /tmp liegt oft im Arbeitsspeicher (tmpfs),
  // und jede Testdatei ließ eine Datenbank samt Medienordner zurück — an einem
  // Arbeitstag 3 GB. Noch offene Verbindungen arbeiten auf der gelöschten
  // Datei weiter, bis der Prozess endet.
  app.addHook('onClose', async () => {
    await Promise.all([
      ...['', '-wal', '-shm', '-journal'].map((suffix) => rm(dbFile + suffix, { force: true })),
      rm(mediaDir, { recursive: true, force: true }),
    ]);
  });
  return app;
}

export function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader ?? ''];
  const sessionHeader = headers.find((h) => h.startsWith('mt_session='));
  if (!sessionHeader) throw new Error('Kein Session-Cookie in der Antwort');
  return sessionHeader.split(';')[0]!;
}
