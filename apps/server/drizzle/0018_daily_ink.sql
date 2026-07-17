CREATE TABLE `live_streams` (
	`id` text PRIMARY KEY NOT NULL,
	`channel_id` text NOT NULL,
	`stream_key_hash` text,
	`title` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'offline' NOT NULL,
	`record_vod` integer DEFAULT false NOT NULL,
	`started_at` integer,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_streams_channel_id_unique` ON `live_streams` (`channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `live_streams_stream_key_hash_unique` ON `live_streams` (`stream_key_hash`);--> statement-breakpoint
ALTER TABLE `users` ADD `can_livestream` integer DEFAULT false NOT NULL;