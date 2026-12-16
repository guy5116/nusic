-- Download jobs and the rate budget (milestone 2.3): persisted jobs (phase-2 §2.3, ADR-110) and
-- the sources the duplicate guard skips (data-model.md §Downloads).
CREATE TABLE `download_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`url` text NOT NULL,
	`source_kind` text NOT NULL,
	`status` text NOT NULL,
	`stage` text,
	`progress` real,
	`speed_bps` real,
	`eta_s` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`error_key` text,
	`error_detail` text,
	`options_json` text DEFAULT '{}' NOT NULL,
	`result_track_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`position` real NOT NULL,
	`title` text,
	`artist` text,
	`log_tail` text
);
--> statement-breakpoint
CREATE INDEX `download_jobs_queue_idx` ON `download_jobs` (`status`,`position`);--> statement-breakpoint
CREATE INDEX `download_jobs_updated_idx` ON `download_jobs` (`updated_at`);--> statement-breakpoint
CREATE TABLE `excluded_sources` (
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`reason` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`kind`, `source_id`)
);
