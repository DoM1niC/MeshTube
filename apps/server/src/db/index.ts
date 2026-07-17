import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { env } from '../env.js';
import * as schema from './schema.js';

if (env.DATABASE_URL.startsWith('file:')) {
  mkdirSync(path.dirname(env.DATABASE_URL.slice('file:'.length)), { recursive: true });
}

export const client = createClient({ url: env.DATABASE_URL });
export const db = drizzle(client, { schema });
