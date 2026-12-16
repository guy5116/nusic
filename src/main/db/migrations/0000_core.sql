CREATE TABLE `album_overrides` (
	`track_id` integer PRIMARY KEY NOT NULL,
	`album_id` integer NOT NULL,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`album_id`) REFERENCES `albums`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `albums` (
	`id` integer PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`title_norm` text NOT NULL,
	`album_artist_id` integer,
	`year` integer,
	`is_compilation` integer DEFAULT false NOT NULL,
	`mb_release_id` text,
	`mb_release_group_id` text,
	`cover_hash` text,
	`disc_total` integer,
	`rg_album_gain` real,
	`rg_album_peak` real,
	`identity_key` text NOT NULL,
	`added_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`album_artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `albums_identity_key_unique` ON `albums` (`identity_key`);--> statement-breakpoint
CREATE INDEX `albums_artist_idx` ON `albums` (`album_artist_id`);--> statement-breakpoint
CREATE TABLE `artists` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`sort_key` text NOT NULL,
	`mb_artist_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artists_name_norm_unique` ON `artists` (`name_norm`);--> statement-breakpoint
CREATE TABLE `covers` (
	`hash` text PRIMARY KEY NOT NULL,
	`mime` text NOT NULL,
	`width` integer,
	`height` integer,
	`bytes` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `device_profiles` (
	`device_key` text PRIMARY KEY NOT NULL,
	`label` text,
	`eq_preset_id` integer,
	`volume_cap` real,
	`last_seen_at` integer,
	FOREIGN KEY (`eq_preset_id`) REFERENCES `eq_presets`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `eq_presets` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`bands_json` text NOT NULL,
	`preamp_db` real DEFAULT 0 NOT NULL,
	`builtin` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `library_roots` (
	`id` integer PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`mode` text NOT NULL,
	`added_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_roots_path_unique` ON `library_roots` (`path`);--> statement-breakpoint
CREATE TABLE `meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `playlist_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`playlist_id` integer NOT NULL,
	`track_id` integer,
	`ghost_json` text,
	`ghost_reason` text,
	`position` real NOT NULL,
	FOREIGN KEY (`playlist_id`) REFERENCES `playlists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `playlist_items_order_idx` ON `playlist_items` (`playlist_id`,`position`);--> statement-breakpoint
CREATE INDEX `playlist_items_track_idx` ON `playlist_items` (`track_id`);--> statement-breakpoint
CREATE TABLE `playlist_snapshots` (
	`id` integer PRIMARY KEY NOT NULL,
	`playlist_id` integer NOT NULL,
	`items_json` text NOT NULL,
	`reason` text NOT NULL,
	`at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`playlist_id`) REFERENCES `playlists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `playlists` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`rules_json` text,
	`link_json` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plays` (
	`id` integer PRIMARY KEY NOT NULL,
	`track_id` integer,
	`track_snapshot_json` text NOT NULL,
	`started_at` integer NOT NULL,
	`ms_listened` integer NOT NULL,
	`completed` integer NOT NULL,
	`skipped` integer NOT NULL,
	`output_device` text,
	`source` text DEFAULT 'local' NOT NULL,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `plays_track_idx` ON `plays` (`track_id`);--> statement-breakpoint
CREATE INDEX `plays_started_idx` ON `plays` (`started_at`);--> statement-breakpoint
CREATE TABLE `track_artists` (
	`track_id` integer NOT NULL,
	`artist_id` integer NOT NULL,
	`role` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`track_id`, `artist_id`, `role`),
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `track_artists_artist_idx` ON `track_artists` (`artist_id`);--> statement-breakpoint
CREATE TABLE `track_sources` (
	`track_id` integer NOT NULL,
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`url` text,
	`import_item_id` integer,
	`match_score` real,
	`tool_version` text,
	`downloaded_at` integer,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `track_sources_kind_source_uq` ON `track_sources` (`kind`,`source_id`);--> statement-breakpoint
CREATE INDEX `track_sources_track_idx` ON `track_sources` (`track_id`);--> statement-breakpoint
CREATE TABLE `tracks` (
	`id` integer PRIMARY KEY NOT NULL,
	`root_id` integer NOT NULL,
	`rel_path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime_ms` integer NOT NULL,
	`audio_hash` text,
	`duration_ms` integer,
	`container` text,
	`codec` text,
	`bitrate` integer,
	`sample_rate` integer,
	`channels` integer,
	`title` text NOT NULL,
	`sort_key` text NOT NULL,
	`album_id` integer,
	`track_no` integer,
	`track_total` integer,
	`disc_no` integer,
	`year` integer,
	`genres_json` text DEFAULT '[]' NOT NULL,
	`explicit` integer DEFAULT false NOT NULL,
	`isrc` text,
	`mb_recording_id` text,
	`rg_track_gain` real,
	`rg_track_peak` real,
	`lufs` real,
	`true_peak` real,
	`silence_start_ms` integer,
	`silence_end_ms` integer,
	`enc_delay` integer,
	`enc_padding` integer,
	`cover_hash` text,
	`has_lyrics` integer DEFAULT false NOT NULL,
	`has_synced_lyrics` integer DEFAULT false NOT NULL,
	`rating` integer,
	`loved` integer DEFAULT false NOT NULL,
	`play_count` integer DEFAULT 0 NOT NULL,
	`skip_count` integer DEFAULT 0 NOT NULL,
	`last_played_at` integer,
	`added_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`missing_since` integer,
	`scan_error` text,
	FOREIGN KEY (`root_id`) REFERENCES `library_roots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`album_id`) REFERENCES `albums`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tracks_root_path_uq` ON `tracks` (`root_id`,`rel_path`);--> statement-breakpoint
CREATE INDEX `tracks_album_idx` ON `tracks` (`album_id`);--> statement-breakpoint
CREATE INDEX `tracks_sort_idx` ON `tracks` (`sort_key`);--> statement-breakpoint
CREATE INDEX `tracks_added_idx` ON `tracks` (`added_at`);--> statement-breakpoint
CREATE INDEX `tracks_size_duration_idx` ON `tracks` (`size`,`duration_ms`);--> statement-breakpoint
CREATE TABLE `waveforms` (
	`track_id` integer PRIMARY KEY NOT NULL,
	`peaks` blob NOT NULL,
	`version` integer NOT NULL,
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade
);
