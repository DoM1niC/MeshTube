CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`video_id` text,
	`comment_id` text,
	`actor_user_id` text,
	`actor_channel_id` text,
	`read_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notifications_user_created_idx` ON `notifications` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `follows` ADD `notify_level` text DEFAULT 'personalized' NOT NULL;--> statement-breakpoint
ALTER TABLE `videos` ADD `followers_notified_at` integer;