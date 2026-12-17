-- The matcher (milestone 3.2, matching.md): each import item's scored candidates, YouTube searches
-- cached by normalized query for 30 days, channel trust for the review queue (3.3), and whether a
-- session looks for the songs the library lacks.
CREATE TABLE `channel_trust` (
	`channel_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`accepted` integer DEFAULT 0 NOT NULL,
	`rejected` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `match_cache` (
	`query_norm` text PRIMARY KEY NOT NULL,
	`results_json` text NOT NULL,
	`fetched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `match_candidates` (
	`id` integer PRIMARY KEY NOT NULL,
	`import_item_id` integer NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`channel` text,
	`album` text,
	`duration_ms` integer,
	`result_type` text NOT NULL,
	`score` real NOT NULL,
	`explain_json` text NOT NULL,
	FOREIGN KEY (`import_item_id`) REFERENCES `import_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `match_candidates_item_idx` ON `match_candidates` (`import_item_id`);--> statement-breakpoint
CREATE INDEX `match_candidates_url_idx` ON `match_candidates` (`url`);--> statement-breakpoint
ALTER TABLE `import_sessions` ADD `search` integer DEFAULT false NOT NULL;