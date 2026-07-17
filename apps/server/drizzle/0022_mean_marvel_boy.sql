CREATE TABLE `video_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_categories_slug_unique` ON `video_categories` (`slug`);--> statement-breakpoint
ALTER TABLE `videos` ADD `category_id` text REFERENCES video_categories(id);--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('45fb645d-eb68-4097-b994-5dbe6925fe94', 'musik', 'Musik', 0, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('31887bbb-2f18-496d-a231-cb809e55b59f', 'gaming', 'Gaming', 1, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('95e9372f-835e-4ebf-b3d0-d2e2799da6c2', 'film-und-animation', 'Film & Animation', 2, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('d9ea0992-0215-4d8b-a9e5-5ec97cbbca59', 'bildung', 'Bildung', 3, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('097819fa-4ca1-4d40-b627-e0c014723683', 'wissenschaft-und-technik', 'Wissenschaft & Technik', 4, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('4b2895e8-0831-402b-9e05-3826d85cf2d3', 'nachrichten-und-politik', 'Nachrichten & Politik', 5, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('35725e26-4e80-4b6e-8b56-888dff27989e', 'sport', 'Sport', 6, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('fb77cee8-3ebb-41e6-a986-78d2b2b7dbd0', 'unterhaltung', 'Unterhaltung', 7, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('a0ca3f66-8c9c-48ff-9d03-e02de9ad5967', 'vlogs', 'Vlogs & Menschen', 8, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('0604ad0f-4076-4429-9c06-e564197b2ea1', 'kochen', 'Kochen & Genuss', 9, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('2118ca57-2cd3-4e7a-82c2-51f8116d01b2', 'reisen', 'Reisen & Events', 10, (strftime('%s','now')*1000));--> statement-breakpoint
INSERT INTO `video_categories` (`id`, `slug`, `name`, `position`, `created_at`) VALUES ('2adfb5a9-822c-4da2-a4fb-429f156beadc', 'comedy', 'Comedy', 11, (strftime('%s','now')*1000));