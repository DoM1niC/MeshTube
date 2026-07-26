ALTER TABLE `feed_impressions` ADD `last_seen_at` integer;--> statement-breakpoint
ALTER TABLE `feed_impressions` ADD `seen_count` integer DEFAULT 0 NOT NULL;