CREATE TABLE `channel_syncs` (
	`channel_id` text PRIMARY KEY NOT NULL,
	`source_url` text NOT NULL,
	`source` text DEFAULT 'ytdlp' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`interval_minutes` integer DEFAULT 720 NOT NULL,
	`sync_since` integer,
	`max_videos` integer DEFAULT 0 NOT NULL,
	`last_synced_at` integer,
	`last_error` text,
	`last_videos_queued` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `channel_import_jobs` ADD `target_channel_id` text REFERENCES channels(id);--> statement-breakpoint
ALTER TABLE `channel_import_jobs` ADD `sync_since` integer;--> statement-breakpoint
ALTER TABLE `channel_import_jobs` ADD `keep_in_sync` integer DEFAULT false NOT NULL;