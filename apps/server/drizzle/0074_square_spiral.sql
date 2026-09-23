CREATE TABLE `cast_links` (
	`screen_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	PRIMARY KEY(`screen_id`, `user_id`),
	FOREIGN KEY (`screen_id`) REFERENCES `cast_screens`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `cast_links_user_idx` ON `cast_links` (`user_id`);--> statement-breakpoint
CREATE TABLE `cast_screens` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`name` text NOT NULL,
	`user_id` text,
	`link_code` text,
	`link_code_expires_at` integer,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cast_screens_secret_hash_unique` ON `cast_screens` (`secret_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `cast_screens_link_code_unique` ON `cast_screens` (`link_code`);