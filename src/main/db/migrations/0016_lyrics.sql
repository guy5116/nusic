-- Lyrics (milestone 4.7, ADR-280, ADR-281): one row per source of a track's lyrics, the .lrc
-- signature the scanner compares, and the word index (data-model.md §Search; rowid = track id).
CREATE TABLE `track_lyrics` (
	`track_id` integer NOT NULL,
	`source` text NOT NULL,
	`synced` integer NOT NULL,
	`lines_json` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`track_id`, `source`),
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `tracks` ADD `lrc_sig` text;--> statement-breakpoint
-- Tracks whose tags hold lyrics were scanned before the scanner kept them: a signature no .lrc
-- can have makes the next scan read them again.
UPDATE `tracks` SET `lrc_sig` = 'rescan' WHERE `has_lyrics` = 1;--> statement-breakpoint
CREATE VIRTUAL TABLE `lyrics_fts` USING fts5(
  track_id UNINDEXED, text,
  tokenize='unicode61 remove_diacritics 2'
);
