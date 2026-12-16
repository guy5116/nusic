ALTER TABLE `covers` ADD `state` text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE `tracks` ADD `art_sig` text;