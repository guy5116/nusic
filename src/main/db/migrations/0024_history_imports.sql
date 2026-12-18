-- Imported listening history (milestone 3.7, ADR-450): one row per import, so its plays are undone
-- or removed together. drizzle-kit leaves ON DELETE out of an added column's reference; it is
-- written here by hand, as schema.ts declares it.
CREATE TABLE `history_imports` (
	`id` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	`skipped` integer DEFAULT 0 NOT NULL,
	`plays` integer DEFAULT 0 NOT NULL,
	`matched` integer DEFAULT 0 NOT NULL,
	`first_at` integer,
	`last_at` integer
);
--> statement-breakpoint
ALTER TABLE `plays` ADD `history_id` integer REFERENCES history_imports(id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `plays_history_idx` ON `plays` (`history_id`);
