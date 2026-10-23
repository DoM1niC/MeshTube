CREATE TABLE `handoff_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`purpose` text NOT NULL,
	`code_hash` text NOT NULL,
	`challenge` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `handoff_codes_code_hash_unique` ON `handoff_codes` (`code_hash`);--> statement-breakpoint
CREATE INDEX `handoff_codes_user_idx` ON `handoff_codes` (`user_id`);