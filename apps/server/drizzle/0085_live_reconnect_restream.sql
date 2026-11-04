CREATE TABLE `live_stream_destinations` (
	`id` text PRIMARY KEY NOT NULL,
	`channel_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`stream_key_enc` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `live_stream_destinations_channel_idx` ON `live_stream_destinations` (`channel_id`);--> statement-breakpoint
ALTER TABLE `live_streams` ADD `offline_since` integer;--> statement-breakpoint
ALTER TABLE `live_streams` ADD `restream_configured` integer DEFAULT false NOT NULL;