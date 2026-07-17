import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

// Muss VOR dem Import von env.ts/app.ts laufen — deshalb dynamische Imports.
export async function createTestApp(): Promise<FastifyInstance> {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = `file:${path.join(os.tmpdir(), `meshtube-test-${randomUUID()}.db`)}`;
  process.env.MEDIA_DIR = path.join(os.tmpdir(), `meshtube-test-media-${randomUUID()}`);
  process.env.APP_SECRET = 'test-secret-nur-fuer-tests-123456';

  const { runMigrations } = await import('../src/db/migrations.js');
  await runMigrations();
  const { buildApp } = await import('../src/app.js');
  return buildApp();
}

export function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader ?? ''];
  const sessionHeader = headers.find((h) => h.startsWith('mt_session='));
  if (!sessionHeader) throw new Error('Kein Session-Cookie in der Antwort');
  return sessionHeader.split(';')[0]!;
}
