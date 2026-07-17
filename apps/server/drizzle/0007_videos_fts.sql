-- Volltextsuche (SQLite FTS5). Der Index wird vom Such-Service in
-- src/services/search.ts gepflegt (reindexVideo/removeFromIndex) —
-- beim Wechsel auf PostgreSQL (Phase 9) ersetzt tsvector diese Tabelle.
CREATE VIRTUAL TABLE IF NOT EXISTS `videos_fts` USING fts5(
	`video_id` UNINDEXED,
	`title`,
	`description`,
	`tags`,
	`channel_name`,
	tokenize = 'unicode61 remove_diacritics 2'
);
