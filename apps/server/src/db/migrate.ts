import { closeDatabase } from './index.js';
import { runMigrations } from './migrations.js';

await runMigrations();
console.log('Migrationen angewendet.');
await closeDatabase();
