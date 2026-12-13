CREATE TABLE `import_skips` (
	`channel_id` text NOT NULL,
	`url` text NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`channel_id`, `url`),
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `import_skips_channel_idx` ON `import_skips` (`channel_id`);