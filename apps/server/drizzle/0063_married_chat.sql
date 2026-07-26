CREATE TABLE `feed_impressions` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`surface` text NOT NULL,
	`session_id` text NOT NULL,
	`session_page` integer DEFAULT 1 NOT NULL,
	`first_served_at` integer NOT NULL,
	`last_served_at` integer NOT NULL,
	`served_count` integer DEFAULT 1 NOT NULL,
	`dwell_ms` integer DEFAULT 0 NOT NULL,
	`outcome` text DEFAULT 'none' NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `feed_impressions_session_idx` ON `feed_impressions` (`user_id`,`session_id`);--> statement-breakpoint
CREATE INDEX `feed_impressions_served_idx` ON `feed_impressions` (`user_id`,`last_served_at`);--> statement-breakpoint
CREATE TABLE `user_interests` (
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`weight` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `ref_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `users` ADD `interests_seeded_at` integer;