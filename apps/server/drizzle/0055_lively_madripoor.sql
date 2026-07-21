PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_playlist_items` (
	`playlist_id` text NOT NULL,
	`video_id` text NOT NULL,
	`kind` text DEFAULT 'local' NOT NULL,
	`position` integer NOT NULL,
	`added_at` integer NOT NULL,
	PRIMARY KEY(`playlist_id`, `video_id`),
	FOREIGN KEY (`playlist_id`) REFERENCES `playlists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_playlist_items`("playlist_id", "video_id", "position", "added_at") SELECT "playlist_id", "video_id", "position", "added_at" FROM `playlist_items`;--> statement-breakpoint
DROP TABLE `playlist_items`;--> statement-breakpoint
ALTER TABLE `__new_playlist_items` RENAME TO `playlist_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;