CREATE INDEX `comments_video_parent_created_idx` ON `comments` (`video_id`,`parent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comments_parent_created_idx` ON `comments` (`parent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `remote_videos_actor_published_idx` ON `remote_videos` (`remote_actor_id`,`published_at`);--> statement-breakpoint
CREATE INDEX `transcode_jobs_status_created_idx` ON `transcode_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `video_tags_tag_idx` ON `video_tags` (`tag_id`);