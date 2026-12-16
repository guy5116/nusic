-- Loudness and analysis (milestone 4.2): when the analyzer last ran on each file, why it failed,
-- and its backlog, newest first (ADR-233).
ALTER TABLE `tracks` ADD `analyzed_mtime` integer;--> statement-breakpoint
ALTER TABLE `tracks` ADD `analysis_error` text;--> statement-breakpoint
CREATE INDEX `tracks_analysis_todo` ON `tracks` (`added_at`,`id`) WHERE missing_since IS NULL AND analyzed_mtime IS NOT mtime_ms;
