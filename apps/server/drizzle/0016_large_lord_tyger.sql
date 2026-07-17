CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`video_id` text NOT NULL,
	`reporter_id` text,
	`reason` text NOT NULL,
	`detail` text,
	`status` text DEFAULT 'open' NOT NULL,
	`handled_by_id` text,
	`handled_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reporter_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `reports_status_created_idx` ON `reports` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `reports_video_idx` ON `reports` (`video_id`);--> statement-breakpoint
CREATE INDEX `reports_reporter_video_idx` ON `reports` (`reporter_id`,`video_id`);