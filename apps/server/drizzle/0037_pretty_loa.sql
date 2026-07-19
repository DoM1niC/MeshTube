CREATE TABLE `comment_reactions` (
	`comment_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`comment_id`, `user_id`),
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `comments` ADD `likes_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `video_quota_bytes` integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `video_quota_daily_bytes` integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE `videos` ADD `original_size_bytes` integer;--> statement-breakpoint
ALTER TABLE `videos` ADD `storage_bytes` integer;