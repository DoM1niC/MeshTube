CREATE TABLE `video_captions` (
	`id` text PRIMARY KEY NOT NULL,
	`video_id` text NOT NULL,
	`lang` text NOT NULL,
	`label` text NOT NULL,
	`path` text NOT NULL,
	`auto_generated` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_captions_video_lang_uq` ON `video_captions` (`video_id`,`lang`);