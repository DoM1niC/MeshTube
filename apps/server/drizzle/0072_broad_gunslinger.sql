CREATE TABLE `device_logins` (
	`id` text PRIMARY KEY NOT NULL,
	`user_code` text NOT NULL,
	`device_code_hash` text NOT NULL,
	`device_name` text NOT NULL,
	`status` text NOT NULL,
	`user_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_logins_user_code_unique` ON `device_logins` (`user_code`);--> statement-breakpoint
CREATE UNIQUE INDEX `device_logins_device_code_hash_unique` ON `device_logins` (`device_code_hash`);