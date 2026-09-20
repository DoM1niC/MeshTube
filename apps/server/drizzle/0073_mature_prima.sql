ALTER TABLE `channel_import_jobs` ADD `content_kind` text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_syncs` ADD `content_kind` text DEFAULT 'all' NOT NULL;