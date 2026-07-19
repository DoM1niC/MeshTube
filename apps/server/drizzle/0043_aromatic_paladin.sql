ALTER TABLE `videos` ADD `live_stream_id` text REFERENCES live_streams(id);--> statement-breakpoint
ALTER TABLE `videos` ADD `live_started_at` integer;