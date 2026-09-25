PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_watch_parties` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`host_id` text NOT NULL,
	`video_kind` text DEFAULT 'video' NOT NULL,
	`video_id` text NOT NULL,
	`control_mode` text DEFAULT 'host' NOT NULL,
	`playing` integer DEFAULT false NOT NULL,
	`position_ms` integer DEFAULT 0 NOT NULL,
	`position_at` integer NOT NULL,
	`rate_milli` integer DEFAULT 1000 NOT NULL,
	`seq` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`last_active_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`host_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_watch_parties`("id", "code", "host_id", "video_kind", "video_id", "control_mode", "playing", "position_ms", "position_at", "rate_milli", "seq", "created_at", "last_active_at", "ended_at") SELECT "id", "code", "host_id", 'video', "video_id", "control_mode", "playing", "position_ms", "position_at", "rate_milli", "seq", "created_at", "last_active_at", "ended_at" FROM `watch_parties`;--> statement-breakpoint
DROP TABLE `watch_parties`;--> statement-breakpoint
ALTER TABLE `__new_watch_parties` RENAME TO `watch_parties`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `watch_parties_code_unique` ON `watch_parties` (`code`);--> statement-breakpoint
CREATE INDEX `watch_parties_host_idx` ON `watch_parties` (`host_id`);