-- Browse views and search (milestone 1.3, ADR-060, ADR-061). Sort keys are denormalized onto
-- tracks so every Songs sort is a covering index scan over present tracks; the trigram index
-- becomes diacritic-insensitive like the word index.
ALTER TABLE `albums` ADD `sort_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- title_norm is already normalized (text.ts normalize); strip a leading article as sortKey() does.
UPDATE `albums` SET `sort_key` = CASE
  WHEN title_norm LIKE 'the _%' THEN substr(title_norm, 5)
  WHEN title_norm LIKE 'an _%' THEN substr(title_norm, 4)
  WHEN title_norm LIKE 'a _%' THEN substr(title_norm, 3)
  ELSE title_norm END;--> statement-breakpoint
ALTER TABLE `tracks` ADD `artist_sort` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `tracks` ADD `album_sort` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `tracks` ADD `dir` text GENERATED ALWAYS AS (rtrim(rel_path, replace(rel_path, '/', ''))) VIRTUAL;--> statement-breakpoint
UPDATE `tracks` SET
  `artist_sort` = coalesce((SELECT a.sort_key FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
    WHERE ta.track_id = tracks.id AND ta.position = 0 AND ta.role != 'remixer'), ''),
  `album_sort` = coalesce((SELECT sort_key FROM albums WHERE id = tracks.album_id), '');--> statement-breakpoint
DROP INDEX `tracks_sort_idx`;--> statement-breakpoint
DROP INDEX `tracks_added_idx`;--> statement-breakpoint
CREATE INDEX `tracks_by_title` ON `tracks` (`sort_key`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_artist` ON `tracks` (`artist_sort`,`album_sort`,`album_id`,`disc_no`,`track_no`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_album` ON `tracks` (`album_sort`,`album_id`,`disc_no`,`track_no`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_year` ON `tracks` (`year`,`album_sort`,`album_id`,`disc_no`,`track_no`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_genre` ON `tracks` (`genres_json`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_duration` ON `tracks` (`duration_ms`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_added` ON `tracks` (`added_at`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_plays` ON `tracks` (`play_count`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_dir` ON `tracks` (`root_id`,`dir`,`rel_path`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `albums_sort_idx` ON `albums` (`sort_key`,`id`);--> statement-breakpoint
CREATE VIRTUAL TABLE `tracks_tri_new` USING fts5(
  title, artists, album,
  tokenize='trigram remove_diacritics 1'
);--> statement-breakpoint
INSERT INTO `tracks_tri_new` (rowid, title, artists, album)
  SELECT rowid, title, artists, album FROM `tracks_tri`;--> statement-breakpoint
DROP TABLE `tracks_tri`;--> statement-breakpoint
ALTER TABLE `tracks_tri_new` RENAME TO `tracks_tri`;
