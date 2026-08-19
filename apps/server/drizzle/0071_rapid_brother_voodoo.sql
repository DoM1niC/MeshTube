ALTER TABLE `live_streams` ADD `ingest_protocol` text;--> statement-breakpoint
ALTER TABLE `live_streams` ADD `hls_fallback` integer DEFAULT false NOT NULL;