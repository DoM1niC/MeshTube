PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_channel_syncs` (
	`channel_id` text PRIMARY KEY NOT NULL,
	`source_url` text NOT NULL,
	`source` text DEFAULT 'ytdlp' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`interval_minutes` integer DEFAULT 60 NOT NULL,
	`sync_since` integer,
	`max_videos` integer DEFAULT 0 NOT NULL,
	`backfill_cursor` integer DEFAULT 0 NOT NULL,
	`last_synced_at` integer,
	`last_error` text,
	`last_videos_queued` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_channel_syncs`("channel_id", "source_url", "source", "enabled", "interval_minutes", "sync_since", "max_videos", "backfill_cursor", "last_synced_at", "last_error", "last_videos_queued", "created_at") SELECT "channel_id", "source_url", "source", "enabled", "interval_minutes", "sync_since", "max_videos", "backfill_cursor", "last_synced_at", "last_error", "last_videos_queued", "created_at" FROM `channel_syncs`;--> statement-breakpoint
DROP TABLE `channel_syncs`;--> statement-breakpoint
ALTER TABLE `__new_channel_syncs` RENAME TO `channel_syncs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;