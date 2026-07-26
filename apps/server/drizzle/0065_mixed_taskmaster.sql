CREATE TABLE `video_remote_reactions` (
	`video_id` text NOT NULL,
	`remote_actor_id` text NOT NULL,
	`type` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`video_id`, `remote_actor_id`),
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`video_id` text NOT NULL,
	`user_id` text,
	`remote_actor_id` text,
	`remote_uri` text,
	`author_name` text,
	`parent_id` text,
	`text` text NOT NULL,
	`likes_count` integer DEFAULT 0 NOT NULL,
	`dislikes_count` integer DEFAULT 0 NOT NULL,
	`edited_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_comments`("id", "video_id", "user_id", "remote_actor_id", "remote_uri", "author_name", "parent_id", "text", "likes_count", "dislikes_count", "edited_at", "created_at") SELECT "id", "video_id", "user_id", NULL, NULL, NULL, "parent_id", "text", "likes_count", "dislikes_count", "edited_at", "created_at" FROM `comments`;--> statement-breakpoint
DROP TABLE `comments`;--> statement-breakpoint
ALTER TABLE `__new_comments` RENAME TO `comments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `comments_remote_uri_unique` ON `comments` (`remote_uri`);