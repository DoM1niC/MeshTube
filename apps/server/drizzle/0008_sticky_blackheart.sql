CREATE TABLE `channel_followers` (
	`channel_id` text NOT NULL,
	`remote_actor_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`channel_id`, `remote_actor_id`),
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `follows` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`channel_id` text,
	`remote_actor_id` text,
	`accepted` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `remote_actors` (
	`id` text PRIMARY KEY NOT NULL,
	`uri` text NOT NULL,
	`type` text DEFAULT 'Group' NOT NULL,
	`handle` text NOT NULL,
	`domain` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`inbox_url` text NOT NULL,
	`shared_inbox_url` text,
	`public_key_pem` text,
	`avatar_url` text,
	`last_fetched_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `remote_actors_uri_unique` ON `remote_actors` (`uri`);--> statement-breakpoint
CREATE TABLE `remote_videos` (
	`id` text PRIMARY KEY NOT NULL,
	`remote_actor_id` text NOT NULL,
	`uri` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`duration_seconds` integer,
	`thumbnail_url` text,
	`hls_url` text,
	`watch_url` text,
	`published_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `remote_videos_uri_unique` ON `remote_videos` (`uri`);--> statement-breakpoint
ALTER TABLE `channels` ADD `ap_public_key_pem` text;--> statement-breakpoint
ALTER TABLE `channels` ADD `ap_private_key_pem_enc` text;