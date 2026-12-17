-- Scrobbling (milestone 4.9, ADR-302): scrobbles waiting to be sent, written with the listen
-- and deleted once the service took them.
CREATE TABLE `scrobble_queue` (
	`id` integer PRIMARY KEY NOT NULL,
	`service` text NOT NULL,
	`payload_json` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scrobble_queue_by_service` ON `scrobble_queue` (`service`,`id`);