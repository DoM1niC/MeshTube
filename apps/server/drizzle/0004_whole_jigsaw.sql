ALTER TABLE `transcode_jobs` ADD `type` text DEFAULT 'transcode' NOT NULL;--> statement-breakpoint
ALTER TABLE `transcode_jobs` ADD `source_url` text;--> statement-breakpoint
ALTER TABLE `videos` ADD `imported_from` text;