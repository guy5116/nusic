CREATE TABLE `net_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`host` text NOT NULL,
	`purpose` text NOT NULL,
	`bytes_out` integer NOT NULL,
	`bytes_in` integer NOT NULL,
	`status` integer
);
