-- Playlist imports (milestone 3.1): sessions and their items (data-model.md §Downloads and
-- imports). A session fills one local playlist; its pending items are where a resume starts (ADR-151).
CREATE TABLE `import_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`position` integer NOT NULL,
	`raw_json` text NOT NULL,
	`norm_title` text NOT NULL,
	`norm_artists` text NOT NULL,
	`album` text,
	`duration_ms` integer,
	`isrc` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`chosen_candidate_id` integer,
	`track_id` integer,
	FOREIGN KEY (`session_id`) REFERENCES `import_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `import_items_session_idx` ON `import_items` (`session_id`,`status`,`position`);--> statement-breakpoint
CREATE TABLE `import_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`source_kind` text NOT NULL,
	`source_ref` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`playlist_id` integer,
	FOREIGN KEY (`playlist_id`) REFERENCES `playlists`(`id`) ON UPDATE no action ON DELETE set null
);
