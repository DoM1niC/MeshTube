ALTER TABLE `channel_import_jobs` ADD `backfill_start` integer;--> statement-breakpoint
ALTER TABLE `channel_syncs` ADD `backfill_cursor` integer DEFAULT 0 NOT NULL;