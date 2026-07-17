CREATE TABLE `emotes` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`image_path` text NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `emotes_code_unique` ON `emotes` (`code`);