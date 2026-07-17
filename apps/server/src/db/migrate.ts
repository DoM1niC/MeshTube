import { client } from './index.js';
import { runMigrations } from './migrations.js';

await runMigrations();
console.log('Migrationen angewendet.');
client.close();
