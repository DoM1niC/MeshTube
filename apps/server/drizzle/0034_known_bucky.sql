ALTER TABLE `remote_videos` ADD `is_short` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `videos` ADD `short_preference` text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
-- Backfill (neue Regel „Dauer <= 180 s => Short", Format egal): bestehende kurze
-- 16:9-Videos/Importe werden zu Shorts; Remote-Videos analog. Nur die Richtung
-- Video->Short - alte Shorts waren per Definition bereits <= 180 s.
UPDATE `videos` SET `is_short` = 1 WHERE `is_short` = 0 AND `duration_seconds` IS NOT NULL AND `duration_seconds` <= 180;--> statement-breakpoint
UPDATE `remote_videos` SET `is_short` = 1 WHERE `duration_seconds` IS NOT NULL AND `duration_seconds` <= 180;
