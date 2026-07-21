CREATE TABLE `channel_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`channel_id` text,
	`remote_actor_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`remote_actor_id`) REFERENCES `remote_actors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `channel_blocks_user_idx` ON `channel_blocks` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_blocks_user_channel_uq` ON `channel_blocks` (`user_id`,`channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_blocks_user_remote_uq` ON `channel_blocks` (`user_id`,`remote_actor_id`);