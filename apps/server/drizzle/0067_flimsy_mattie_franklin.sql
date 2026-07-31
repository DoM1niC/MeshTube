CREATE TABLE `remote_media_hosts` (
	`host` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'auto' NOT NULL,
	`cors_ok` integer,
	`reason` text,
	`checked_at` integer,
	`sample_url` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`last_failure_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
