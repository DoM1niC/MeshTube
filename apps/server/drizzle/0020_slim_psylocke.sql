ALTER TABLE `live_streams` ADD `category` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `live_streams` ADD `tags` text DEFAULT '[]' NOT NULL;