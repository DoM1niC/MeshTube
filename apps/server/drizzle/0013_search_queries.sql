CREATE TABLE `search_queries` (
	`id` text PRIMARY KEY NOT NULL,
	`query` text NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`last_searched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_queries_query_unique` ON `search_queries` (`query`);