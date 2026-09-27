import path from 'node:path';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { db, prepareDatabase } from './index.js';

export async function runMigrations(): Promise<void> {
  // WAL + synchronous=NORMAL je Verbindung — vor allem anderen (siehe db/index.ts)
  await prepareDatabase();
  await migrate(db, {
    migrationsFolder: path.join(import.meta.dirname, '..', '..', 'drizzle'),
  });
}
