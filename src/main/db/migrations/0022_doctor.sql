-- Library Doctor (milestone 4.8, ADR-291, ADR-292, ADR-296): what the prober read from each file
-- (its audio hash and an MP3's seek header), the analyzer's clipping and high-frequency measures,
-- and the findings the user set aside.
CREATE TABLE `doctor_ignored` (
	`check` text NOT NULL,
	`key` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`check`, `key`)
);
--> statement-breakpoint
ALTER TABLE `tracks` ADD `probed_mtime` integer;--> statement-breakpoint
ALTER TABLE `tracks` ADD `mp3_header` text;--> statement-breakpoint
ALTER TABLE `tracks` ADD `clip_count` integer;--> statement-breakpoint
ALTER TABLE `tracks` ADD `hf_db` real;--> statement-breakpoint
CREATE INDEX `tracks_audio_hash_idx` ON `tracks` (`audio_hash`);
