DROP INDEX `videos_category_idx`;--> statement-breakpoint
-- Ausdrucks-Index von Hand korrigiert: drizzle-kit zerlegt coalesce(…) am Komma
CREATE INDEX `videos_feed_sort_idx` ON `videos` (`visibility`,`status`,`is_short`,coalesce("published_at", "created_at"));--> statement-breakpoint
CREATE INDEX `videos_channel_kind_idx` ON `videos` (`channel_id`,`is_short`,`published_at`);--> statement-breakpoint
CREATE INDEX `videos_category_idx` ON `videos` (`category_id`,`published_at`);