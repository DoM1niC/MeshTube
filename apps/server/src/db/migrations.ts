import path from 'node:path';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { db } from './index.js';

export async function runMigrations(): Promise<void> {
  await migrate(db, {
    migrationsFolder: path.join(import.meta.dirname, '..', '..', 'drizzle'),
  });
}
