CREATE TABLE `chat_guests` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`ip_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_guests_token_hash_unique` ON `chat_guests` (`token_hash`);--> statement-breakpoint
CREATE INDEX `chat_guests_last_seen_idx` ON `chat_guests` (`last_seen_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_chat_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`stream_id` text NOT NULL,
	`user_id` text,
	`guest_id` text,
	`guest_name` text,
	`text` text NOT NULL,
	`deleted_at` integer,
	`deleted_by` text,
	`cleared_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`stream_id`) REFERENCES `live_streams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`guest_id`) REFERENCES `chat_guests`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_chat_messages`("id", "stream_id", "user_id", "text", "deleted_at", "deleted_by", "cleared_at", "created_at") SELECT "id", "stream_id", "user_id", "text", "deleted_at", "deleted_by", "cleared_at", "created_at" FROM `chat_messages`;--> statement-breakpoint
DROP TABLE `chat_messages`;--> statement-breakpoint
ALTER TABLE `__new_chat_messages` RENAME TO `chat_messages`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `chat_messages_stream_created_idx` ON `chat_messages` (`stream_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `chat_messages_user_idx` ON `chat_messages` (`user_id`);--> statement-breakpoint
CREATE INDEX `chat_messages_guest_idx` ON `chat_messages` (`guest_id`);--> statement-breakpoint
CREATE TABLE `__new_chat_restrictions` (
	`id` text PRIMARY KEY NOT NULL,
	`channel_id` text NOT NULL,
	`user_id` text,
	`guest_id` text,
	`ip_hash` text,
	`type` text NOT NULL,
	`expires_at` integer,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`guest_id`) REFERENCES `chat_guests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_chat_restrictions`("id", "channel_id", "user_id", "type", "expires_at", "reason", "created_by", "created_at") SELECT "id", "channel_id", "user_id", "type", "expires_at", "reason", "created_by", "created_at" FROM `chat_restrictions`;--> statement-breakpoint
DROP TABLE `chat_restrictions`;--> statement-breakpoint
ALTER TABLE `__new_chat_restrictions` RENAME TO `chat_restrictions`;--> statement-breakpoint
CREATE INDEX `chat_restrictions_channel_user_idx` ON `chat_restrictions` (`channel_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `chat_restrictions_user_idx` ON `chat_restrictions` (`user_id`);--> statement-breakpoint
CREATE INDEX `chat_restrictions_guest_idx` ON `chat_restrictions` (`guest_id`);--> statement-breakpoint
CREATE INDEX `chat_restrictions_channel_ip_idx` ON `chat_restrictions` (`channel_id`,`ip_hash`);--> statement-breakpoint
ALTER TABLE `live_streams` ADD `anonymous_chat` integer DEFAULT false NOT NULL;