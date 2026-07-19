ALTER TABLE `remote_videos` ADD `sensitive` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `sensitive_prefs` text;--> statement-breakpoint
ALTER TABLE `videos` ADD `sensitive_type` text;