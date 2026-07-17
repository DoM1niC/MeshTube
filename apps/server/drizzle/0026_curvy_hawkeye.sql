ALTER TABLE `channel_import_jobs` ADD `source` text DEFAULT 'ytdlp' NOT NULL;--> statement-breakpoint
ALTER TABLE `transcode_jobs` ADD `preset_title` text;--> statement-breakpoint
ALTER TABLE `transcode_jobs` ADD `preset_description` text;