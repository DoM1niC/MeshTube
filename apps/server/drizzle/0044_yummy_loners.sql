CREATE INDEX `follows_user_idx` ON `follows` (`user_id`);--> statement-breakpoint
CREATE INDEX `follows_channel_idx` ON `follows` (`channel_id`);--> statement-breakpoint
CREATE INDEX `videos_feed_idx` ON `videos` (`visibility`,`status`,`is_short`,`published_at`);--> statement-breakpoint
CREATE INDEX `videos_channel_published_idx` ON `videos` (`channel_id`,`published_at`);