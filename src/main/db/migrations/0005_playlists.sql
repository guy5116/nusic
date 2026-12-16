-- Manual playlists (milestone 1.6): the undo log (data-model.md §Undo) and the sidebar order
-- of playlists (ADR-075).
CREATE TABLE `undo_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`payload_json` text NOT NULL,
	`blob_ref` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `playlists` ADD `position` real DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `playlists` SET `position` = `id`;
