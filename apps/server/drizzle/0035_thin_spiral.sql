CREATE TABLE `remote_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`remote_video_id` text NOT NULL,
	`uri` text NOT NULL,
	`parent_id` text,
	`user_id` text,
	`remote_actor_id` text,
	`author_name` text,
	`text` text NOT NULL,
	`published_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`remote_video_id`) REFERENCES `remote_videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `remote_comments_uri_unique` ON `remote_comments` (`uri`);--> statement-breakpoint
CREATE INDEX `remote_comments_video_idx` ON `remote_comments` (`remote_video_id`,`published_at`);--> statement-breakpoint
CREATE TABLE `remote_video_reactions` (
	`user_id` text NOT NULL,
	`remote_video_id` text NOT NULL,
	`type` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `remote_video_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_video_id`) REFERENCES `remote_videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `remote_videos` ADD `views` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `remote_videos` ADD `likes_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `remote_videos` ADD `dislikes_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `remote_videos` ADD `comments_count` integer DEFAULT 0 NOT NULL;