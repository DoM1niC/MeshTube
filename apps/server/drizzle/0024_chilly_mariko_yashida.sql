ALTER TABLE `watch_history` ADD `position_seconds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `watch_history` ADD `duration_seconds` integer;--> statement-breakpoint
ALTER TABLE `watch_history` ADD `completed` integer DEFAULT false NOT NULL;