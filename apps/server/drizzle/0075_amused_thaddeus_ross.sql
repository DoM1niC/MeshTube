CREATE TABLE `watch_parties` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`host_id` text NOT NULL,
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
	FOREIGN KEY (`host_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watch_parties_code_unique` ON `watch_parties` (`code`);--> statement-breakpoint
CREATE INDEX `watch_parties_host_idx` ON `watch_parties` (`host_id`);--> statement-breakpoint
CREATE TABLE `watch_party_members` (
	`party_id` text NOT NULL,
	`user_id` text NOT NULL,
	`joined_at` integer NOT NULL,
	PRIMARY KEY(`party_id`, `user_id`),
	FOREIGN KEY (`party_id`) REFERENCES `watch_parties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `watch_party_members_user_idx` ON `watch_party_members` (`user_id`);