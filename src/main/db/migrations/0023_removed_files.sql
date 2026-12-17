-- Removing songs (milestone 4.9, ADR-200): files whose songs the user removed from the library while
-- the file stayed. Scans and the watcher leave them out until the user brings them back.
CREATE TABLE `removed_files` (
	`root_id` integer NOT NULL,
	`rel_path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime_ms` integer NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`root_id`, `rel_path`),
	FOREIGN KEY (`root_id`) REFERENCES `library_roots`(`id`) ON UPDATE no action ON DELETE cascade
);
