-- Search indexes (data-model.md §Search, architecture.md §11). Kept in sync by repository code
-- in the same transaction as the base-table write. rowid = tracks.id / artists.id / albums.id.
CREATE VIRTUAL TABLE `tracks_fts` USING fts5(
  title, artists, album, genres,
  content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2', prefix='2 3 4'
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `tracks_tri` USING fts5(
  title, artists, album,
  tokenize='trigram'
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `names_fts` USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, name,
  tokenize='unicode61 remove_diacritics 2', prefix='2 3 4'
);
