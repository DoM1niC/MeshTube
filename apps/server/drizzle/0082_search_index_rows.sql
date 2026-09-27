CREATE TABLE `video_search_rows` (
	`video_id` text PRIMARY KEY NOT NULL,
	`fts_rowid` integer NOT NULL
);
--> statement-breakpoint
-- Von Hand ergänzt: bestehende Index-Zeilen übernehmen, je Video die jüngste.
-- Ältere Dubletten und Einträge gelöschter Videos räumt der Abgleich beim Start
-- weg (services/search.ts, backfillSearchIndex).
INSERT INTO `video_search_rows` (`video_id`, `fts_rowid`)
  SELECT `video_id`, max(`rowid`) FROM `videos_fts` GROUP BY `video_id`;
