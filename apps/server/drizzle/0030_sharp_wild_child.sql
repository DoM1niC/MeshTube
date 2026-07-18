ALTER TABLE `users` ADD `username` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
-- Backfill: Bestandsnutzer bekommen als Benutzernamen ihren Default-Kanal-Handle
-- (global eindeutig, kleingeschrieben) — so können sie sich sofort per Username anmelden.
UPDATE `users` SET `username` = (
  SELECT `c`.`handle` FROM `channels` `c`
  WHERE `c`.`user_id` = `users`.`id` AND `c`.`is_default` = 1
  LIMIT 1
) WHERE `username` IS NULL;