CREATE TABLE `scan_issues` (
	`id` integer PRIMARY KEY NOT NULL,
	`root_id` integer NOT NULL,
	`rel_path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime_ms` integer NOT NULL,
	`reason` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`root_id`) REFERENCES `library_roots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scan_issues_root_path_uq` ON `scan_issues` (`root_id`,`rel_path`);--> statement-breakpoint
ALTER TABLE `library_roots` ADD `removed_at` integer;