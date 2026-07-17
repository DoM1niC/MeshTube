import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Key-Value-Tabelle für Admin-/Instanz-Einstellungen (wird ab Phase 1 befüllt).
export const instanceSettings = sqliteTable('instance_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
