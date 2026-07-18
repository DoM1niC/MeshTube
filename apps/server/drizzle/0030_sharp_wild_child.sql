ALTER TABLE `users` ADD `username` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
-- Backfill: Bestandsnutzer bekommen als Benutzernamen ihren Default-Kanal-Handle
-- (global eindeutig, kleingeschrieben) — so können sie sich sofort per Username anmelden.
-- Fallback für Alt-Konten ohne Default-Kanal: zufälliger eindeutiger Name, damit
-- KEIN username NULL bleibt (sonst würde Login per Benutzername für sie nie greifen).
UPDATE `users` SET `username` = COALESCE(
  (SELECT `c`.`handle` FROM `channels` `c`
   WHERE `c`.`user_id` = `users`.`id` AND `c`.`is_default` = 1
   LIMIT 1),
  'user-' || lower(hex(randomblob(5)))
) WHERE `username` IS NULL;