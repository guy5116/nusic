-- Smart playlists, ratings, history (milestone 4.5): the Songs table sorts by rating and Loved
-- through covering indexes, like every other column (ADR-060). Unrated is NULL.
CREATE INDEX `tracks_by_rating` ON `tracks` (`rating`,`id`) WHERE missing_since IS NULL;--> statement-breakpoint
CREATE INDEX `tracks_by_loved` ON `tracks` (`loved`,`id`) WHERE missing_since IS NULL;
