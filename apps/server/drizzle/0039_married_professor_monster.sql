ALTER TABLE `comment_reactions` ADD `type` text DEFAULT 'like' NOT NULL;--> statement-breakpoint
ALTER TABLE `comments` ADD `dislikes_count` integer DEFAULT 0 NOT NULL;