// Drizzle schema (docs/spec/data-model.md). FTS5 tables and their sync live in raw SQL
// (migrations/0001_fts.sql and the repositories).
import { sql } from 'drizzle-orm';
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const now = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`;

export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const libraryRoots = sqliteTable('library_roots', {
  id: integer('id').primaryKey(),
  path: text('path').notNull().unique(),
  mode: text('mode', { enum: ['managed', 'watched', 'portable'] }).notNull(),
  addedAt: integer('added_at').notNull().default(now),
  /** Set when the user removes the folder. Its tracks stay (missing) so stats survive a re-add. */
  removedAt: integer('removed_at'),
});

/** The "Couldn't import" list: files that never became tracks, with why (phase-1 §1.1). */
export const scanIssues = sqliteTable(
  'scan_issues',
  {
    id: integer('id').primaryKey(),
    rootId: integer('root_id')
      .notNull()
      .references(() => libraryRoots.id, { onDelete: 'cascade' }),
    relPath: text('rel_path').notNull(),
    size: integer('size').notNull(),
    mtimeMs: integer('mtime_ms').notNull(),
    reason: text('reason').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [uniqueIndex('scan_issues_root_path_uq').on(t.rootId, t.relPath)],
);

/**
 * Files whose songs the user removed from the library while the file stayed (phase-4 §4.9,
 * ADR-200): scans and the watcher leave them out until the user brings them back.
 */
export const removedFiles = sqliteTable(
  'removed_files',
  {
    rootId: integer('root_id')
      .notNull()
      .references(() => libraryRoots.id, { onDelete: 'cascade' }),
    relPath: text('rel_path').notNull(),
    size: integer('size').notNull(),
    mtimeMs: integer('mtime_ms').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.rootId, t.relPath] })],
);

export const artists = sqliteTable('artists', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  nameNorm: text('name_norm').notNull().unique(),
  sortKey: text('sort_key').notNull(),
  mbArtistId: text('mb_artist_id'),
});

export const albums = sqliteTable(
  'albums',
  {
    id: integer('id').primaryKey(),
    title: text('title').notNull(),
    titleNorm: text('title_norm').notNull(),
    albumArtistId: integer('album_artist_id').references(() => artists.id),
    year: integer('year'),
    isCompilation: integer('is_compilation', { mode: 'boolean' }).notNull().default(false),
    mbReleaseId: text('mb_release_id'),
    mbReleaseGroupId: text('mb_release_group_id'),
    coverHash: text('cover_hash'),
    discTotal: integer('disc_total'),
    rgAlbumGain: real('rg_album_gain'),
    rgAlbumPeak: real('rg_album_peak'),
    identityKey: text('identity_key').notNull().unique(),
    addedAt: integer('added_at').notNull().default(now),
    /** The title's sort key (articles stripped), for the album grid and the Songs table. */
    sortKey: text('sort_key').notNull().default(''),
  },
  (t) => [
    index('albums_artist_idx').on(t.albumArtistId),
    index('albums_sort_idx').on(t.sortKey, t.id),
  ],
);

export const tracks = sqliteTable(
  'tracks',
  {
    id: integer('id').primaryKey(),
    rootId: integer('root_id')
      .notNull()
      .references(() => libraryRoots.id),
    relPath: text('rel_path').notNull(),
    size: integer('size').notNull(),
    mtimeMs: integer('mtime_ms').notNull(),
    /** SHA-256 of the audio frames only, computed by the Doctor (4.8); valid while `probed_mtime` is `mtime_ms`. */
    audioHash: text('audio_hash'),
    /** `mtime_ms` when the Doctor's prober last read the file (ADR-291); any other value: read it again. */
    probedMtime: integer('probed_mtime'),
    /** An MP3's first frame: `xing`, `info`, `vbri` or `none` (no seek header, ADR-018); null for others. */
    mp3Header: text('mp3_header', { enum: ['xing', 'info', 'vbri', 'none'] }),
    durationMs: integer('duration_ms'),
    container: text('container'),
    codec: text('codec'),
    bitrate: integer('bitrate'),
    sampleRate: integer('sample_rate'),
    channels: integer('channels'),
    title: text('title').notNull(),
    sortKey: text('sort_key').notNull(),
    albumId: integer('album_id').references(() => albums.id),
    trackNo: integer('track_no'),
    trackTotal: integer('track_total'),
    discNo: integer('disc_no'),
    year: integer('year'),
    genresJson: text('genres_json').notNull().default('[]'),
    explicit: integer('explicit', { mode: 'boolean' }).notNull().default(false),
    isrc: text('isrc'),
    mbRecordingId: text('mb_recording_id'),
    rgTrackGain: real('rg_track_gain'),
    rgTrackPeak: real('rg_track_peak'),
    /** Integrated loudness (EBU R128) from the analyzer; null when unmeasurable (ADR-231). */
    lufs: real('lufs'),
    /** dBTP. */
    truePeak: real('true_peak'),
    /** Where sound starts: the leading silence's length, 0 when there is none (ADR-232). */
    silenceStartMs: integer('silence_start_ms'),
    /** Where the trailing silence starts; null when sound runs to the end (ADR-232). */
    silenceEndMs: integer('silence_end_ms'),
    /** `mtime_ms` when the analyzer last ran; any other value means it must run (again). */
    analyzedMtime: integer('analyzed_mtime'),
    /** Why that run failed; null after a success. */
    analysisError: text('analysis_error'),
    /** Times the decoded audio hit 16-bit full scale; null when analyzed before 4.8 (ADR-292). */
    clipCount: integer('clip_count'),
    /** Energy above 19.5 kHz against the whole band, dB, from a minute mid-track (ADR-292). */
    hfDb: real('hf_db'),
    encDelay: integer('enc_delay'),
    encPadding: integer('enc_padding'),
    coverHash: text('cover_hash'),
    /** Where scan pass 2 found the cover: `tag`, `dir:<folder images>`; null until it ran (ADR-055). */
    artSig: text('art_sig'),
    hasLyrics: integer('has_lyrics', { mode: 'boolean' }).notNull().default(false),
    hasSyncedLyrics: integer('has_synced_lyrics', { mode: 'boolean' }).notNull().default(false),
    /** The .lrc next to the file as the scanner last saw it, `<size>:<mtime>`; null for none (ADR-281). */
    lrcSig: text('lrc_sig'),
    rating: integer('rating'),
    loved: integer('loved', { mode: 'boolean' }).notNull().default(false),
    playCount: integer('play_count').notNull().default(0),
    skipCount: integer('skip_count').notNull().default(0),
    lastPlayedAt: integer('last_played_at'),
    addedAt: integer('added_at').notNull().default(now),
    missingSince: integer('missing_since'),
    scanError: text('scan_error'),
    /** Denormalized for the Songs table's sort indexes (ADR-060): the first credit's sort key. */
    artistSort: text('artist_sort').notNull().default(''),
    /** The album's sort key, denormalized like `artist_sort`. */
    albumSort: text('album_sort').notNull().default(''),
    /** Folder part of `rel_path` with a trailing `/` ('' at the root), for the Folders view. */
    dir: text('dir').generatedAlwaysAs(sql`rtrim(rel_path, replace(rel_path, '/', ''))`, {
      mode: 'virtual',
    }),
  },
  (t) => {
    // Covering indexes over present tracks, one per Songs sort (ADR-060).
    const present = sql`missing_since IS NULL`;
    const albumOrder = [t.albumSort, t.albumId, t.discNo, t.trackNo, t.id] as const;
    return [
      uniqueIndex('tracks_root_path_uq').on(t.rootId, t.relPath),
      index('tracks_album_idx').on(t.albumId),
      index('tracks_size_duration_idx').on(t.size, t.durationMs),
      // Exact duplicates (phase-4 §4.8).
      index('tracks_audio_hash_idx').on(t.audioHash),
      index('tracks_by_title').on(t.sortKey, t.id).where(present),
      index('tracks_by_artist')
        .on(t.artistSort, ...albumOrder)
        .where(present),
      index('tracks_by_album')
        .on(...albumOrder)
        .where(present),
      index('tracks_by_year')
        .on(t.year, ...albumOrder)
        .where(present),
      index('tracks_by_genre').on(t.genresJson, t.id).where(present),
      index('tracks_by_duration').on(t.durationMs, t.id).where(present),
      index('tracks_by_added').on(t.addedAt, t.id).where(present),
      index('tracks_by_plays').on(t.playCount, t.id).where(present),
      index('tracks_by_rating').on(t.rating, t.id).where(present),
      index('tracks_by_loved').on(t.loved, t.id).where(present),
      index('tracks_by_dir').on(t.rootId, t.dir, t.relPath).where(present),
      // The analyzer's backlog, newest first (phase-4 §4.2, ADR-233).
      index('tracks_analysis_todo')
        .on(t.addedAt, t.id)
        .where(sql`missing_since IS NULL AND analyzed_mtime IS NOT mtime_ms`),
    ];
  },
);

export const trackArtists = sqliteTable(
  'track_artists',
  {
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    artistId: integer('artist_id')
      .notNull()
      .references(() => artists.id),
    role: text('role', { enum: ['primary', 'featured', 'remixer'] }).notNull(),
    position: integer('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.artistId, t.role] }),
    index('track_artists_artist_idx').on(t.artistId),
  ],
);

export const trackSources = sqliteTable(
  'track_sources',
  {
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    sourceId: text('source_id').notNull(),
    url: text('url'),
    importItemId: integer('import_item_id'),
    matchScore: real('match_score'),
    toolVersion: text('tool_version'),
    downloadedAt: integer('downloaded_at'),
  },
  (t) => [
    uniqueIndex('track_sources_kind_source_uq').on(t.kind, t.sourceId),
    index('track_sources_track_idx').on(t.trackId),
  ],
);

/**
 * A track's lyrics, one row per source (phase-4 §4.7, ADR-280): its tags and its .lrc (from the
 * scanner), LRCLIB and the tap-to-sync editor. `lines_json` is `Lyrics['lines']`; an LRCLIB row
 * with `[]` is a lookup that found nothing. `lyrics_fts` indexes the words (rowid = track id).
 */
export const trackLyrics = sqliteTable(
  'track_lyrics',
  {
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['user', 'tag', 'lrc', 'lrclib'] }).notNull(),
    synced: integer('synced', { mode: 'boolean' }).notNull(),
    linesJson: text('lines_json').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.trackId, t.source] })],
);

/** Original cover bytes live in userData/covers/<hash>; thumbnails next to them (ADR-056). */
export const covers = sqliteTable('covers', {
  hash: text('hash').primaryKey(),
  mime: text('mime').notNull(),
  width: integer('width'),
  height: integer('height'),
  bytes: integer('bytes').notNull(),
  /** `pending` until the tasks window made thumbnails; `failed` covers show the placeholder. */
  state: text('state', { enum: ['pending', 'ready', 'failed'] })
    .notNull()
    .default('pending'),
});

export const waveforms = sqliteTable('waveforms', {
  trackId: integer('track_id')
    .primaryKey()
    .references(() => tracks.id, { onDelete: 'cascade' }),
  peaks: blob('peaks', { mode: 'buffer' }).notNull(),
  version: integer('version').notNull(),
});

export const albumOverrides = sqliteTable('album_overrides', {
  trackId: integer('track_id')
    .primaryKey()
    .references(() => tracks.id, { onDelete: 'cascade' }),
  albumId: integer('album_id')
    .notNull()
    .references(() => albums.id),
});

export const playlists = sqliteTable('playlists', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['manual', 'smart', 'linked'] }).notNull(),
  rulesJson: text('rules_json'),
  linkJson: text('link_json'),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
  /** Order in the sidebar (ADR-075). */
  position: real('position').notNull().default(0),
});

export const playlistItems = sqliteTable(
  'playlist_items',
  {
    id: integer('id').primaryKey(),
    playlistId: integer('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    trackId: integer('track_id').references(() => tracks.id, { onDelete: 'set null' }),
    ghostJson: text('ghost_json'),
    ghostReason: text('ghost_reason', { enum: ['unmatched', 'removed', 'excluded'] }),
    position: real('position').notNull(),
  },
  (t) => [
    index('playlist_items_order_idx').on(t.playlistId, t.position),
    index('playlist_items_track_idx').on(t.trackId),
  ],
);

export const playlistSnapshots = sqliteTable('playlist_snapshots', {
  id: integer('id').primaryKey(),
  playlistId: integer('playlist_id')
    .notNull()
    .references(() => playlists.id, { onDelete: 'cascade' }),
  itemsJson: text('items_json').notNull(),
  reason: text('reason').notNull(),
  at: integer('at').notNull().default(now),
});

/** Undo entries (data-model.md §Undo): newest first, 30 days or 500 entries. */
export const undoLog = sqliteTable('undo_log', {
  id: integer('id').primaryKey(),
  kind: text('kind').notNull(),
  payloadJson: text('payload_json').notNull(),
  blobRef: text('blob_ref'),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

/**
 * Listening history imported from a service (phase-3 §3.7, ADR-450): one row per import, so its
 * plays can be undone or removed together. `finished_at` is NULL while it is being saved or
 * removed; a launch finds such a row unfinished and removes it whole.
 */
export const historyImports = sqliteTable('history_imports', {
  id: integer('id').primaryKey(),
  source: text('source', { enum: ['spotify', 'lastfm', 'listenbrainz'] }).notNull(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
  finishedAt: integer('finished_at'),
  /** Plays left out: already in the history, too short, or past the cap. */
  skipped: integer('skipped').notNull().default(0),
  // Kept here so the Stats page lists imports without counting their plays (ADR-450).
  plays: integer('plays').notNull().default(0),
  /** Recounted after each pass that looks for songs. */
  matched: integer('matched').notNull().default(0),
  firstAt: integer('first_at'),
  lastAt: integer('last_at'),
});

export const plays = sqliteTable(
  'plays',
  {
    id: integer('id').primaryKey(),
    trackId: integer('track_id').references(() => tracks.id, { onDelete: 'set null' }),
    trackSnapshotJson: text('track_snapshot_json').notNull(),
    startedAt: integer('started_at').notNull(),
    msListened: integer('ms_listened').notNull(),
    completed: integer('completed', { mode: 'boolean' }).notNull(),
    skipped: integer('skipped', { mode: 'boolean' }).notNull(),
    outputDevice: text('output_device'),
    source: text('source', {
      enum: ['local', 'import:spotify', 'import:lastfm', 'import:listenbrainz'],
    })
      .notNull()
      .default('local'),
    /** The import an imported play came with (ADR-450); NULL for a local listen. */
    historyId: integer('history_id').references(() => historyImports.id, { onDelete: 'cascade' }),
  },
  (t) => [
    index('plays_track_idx').on(t.trackId),
    index('plays_started_idx').on(t.startedAt),
    index('plays_history_idx').on(t.historyId),
  ],
);

/**
 * Scrobbles waiting to be sent (phase-4 §4.9, ADR-302): written with the listen, deleted once the
 * service took them. `attempts` counts refusals; `next_attempt_at` holds a row back (Last.fm's
 * daily limit).
 */
export const scrobbleQueue = sqliteTable(
  'scrobble_queue',
  {
    id: integer('id').primaryKey(),
    service: text('service', { enum: ['listenbrainz', 'lastfm'] }).notNull(),
    payloadJson: text('payload_json').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('scrobble_queue_by_service').on(t.service, t.id)],
);

export const eqPresets = sqliteTable('eq_presets', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['graphic', 'parametric'] }).notNull(),
  bandsJson: text('bands_json').notNull(),
  preampDb: real('preamp_db').notNull().default(0),
  builtin: integer('builtin', { mode: 'boolean' }).notNull().default(false),
});

export const deviceProfiles = sqliteTable('device_profiles', {
  deviceKey: text('device_key').primaryKey(),
  label: text('label'),
  eqPresetId: integer('eq_preset_id').references(() => eqPresets.id, { onDelete: 'set null' }),
  volumeCap: real('volume_cap'),
  lastSeenAt: integer('last_seen_at'),
});

/** Network Activity (security.md §4): the newest 5,000 exchanges. Hosts only, never URLs. */
export const netLog = sqliteTable('net_log', {
  id: integer('id').primaryKey(),
  at: integer('at').notNull(),
  host: text('host').notNull(),
  purpose: text('purpose').notNull(),
  bytesOut: integer('bytes_out').notNull(),
  bytesIn: integer('bytes_in').notNull(),
  /** Null when the exchange failed before a status arrived. */
  status: integer('status'),
});

/**
 * Download jobs (phase-2 §2.3, data-model.md §Downloads): the persisted state machine. `status`
 * is the state; `stage` the last working stage the job reached. `position` orders the queue;
 * `title`, `artist`, `error_key` and `log_tail` are what the Downloads view shows (ADR-110).
 */
export const downloadJobs = sqliteTable(
  'download_jobs',
  {
    id: text('id').primaryKey(),
    parentId: text('parent_id'),
    url: text('url').notNull(),
    sourceKind: text('source_kind').notNull(),
    status: text('status').notNull(),
    stage: text('stage'),
    progress: real('progress'),
    speedBps: real('speed_bps'),
    etaS: integer('eta_s'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull().default(0),
    errorCode: text('error_code'),
    errorKey: text('error_key'),
    errorDetail: text('error_detail'),
    optionsJson: text('options_json').notNull().default('{}'),
    resultTrackIdsJson: text('result_track_ids_json').notNull().default('[]'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    position: real('position').notNull(),
    title: text('title'),
    artist: text('artist'),
    /** JSON array of the last redacted log lines: the history's log excerpt. */
    logTail: text('log_tail'),
  },
  (t) => [
    index('download_jobs_queue_idx').on(t.status, t.position),
    index('download_jobs_updated_idx').on(t.updatedAt),
  ],
);

/** "Don't download this again" (data-model.md §Downloads): the duplicate guard skips these. */
export const excludedSources = sqliteTable(
  'excluded_sources',
  {
    kind: text('kind').notNull(),
    sourceId: text('source_id').notNull(),
    reason: text('reason').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.sourceId] })],
);

/**
 * Playlist imports (phase-3 §3.1, data-model.md §Downloads and imports): one session per playlist
 * read from a file or a pasted list. `status` is `matching` (the library check), `searching`
 * (YouTube, 3.2), `done` or `canceled`; `playlist_id` is the local playlist it fills, null once
 * the user deletes it (ADR-151). `search`: songs the library lacks are looked for on YouTube.
 */
export const importSessions = sqliteTable('import_sessions', {
  id: text('id').primaryKey(),
  sourceKind: text('source_kind').notNull(),
  sourceRef: text('source_ref').notNull(),
  name: text('name').notNull(),
  status: text('status').notNull(),
  createdAt: integer('created_at').notNull(),
  playlistId: integer('playlist_id').references(() => playlists.id, { onDelete: 'set null' }),
  search: integer('search', { mode: 'boolean' }).notNull().default(false),
});

/** One entry of an imported playlist, in its order. `raw_json` is what the file said (ADR-151). */
export const importItems = sqliteTable(
  'import_items',
  {
    id: integer('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => importSessions.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    rawJson: text('raw_json').notNull(),
    normTitle: text('norm_title').notNull(),
    /** JSON array of normalized artist names. */
    normArtists: text('norm_artists').notNull(),
    album: text('album'),
    durationMs: integer('duration_ms'),
    isrc: text('isrc'),
    status: text('status', {
      // `search`: not in the library, waiting for its YouTube search (3.2). `removed`: a linked
      // playlist's re-check found it gone upstream (3.6, ADR-212).
      enum: [
        'pending',
        'owned',
        'search',
        'auto',
        'review',
        'not_found',
        'skipped',
        'done',
        'removed',
      ],
    })
      .notNull()
      .default('pending'),
    chosenCandidateId: integer('chosen_candidate_id'),
    trackId: integer('track_id').references(() => tracks.id, { onDelete: 'set null' }),
  },
  // Resume reads a session's pending items in order; the view counts them by status.
  (t) => [index('import_items_session_idx').on(t.sessionId, t.status, t.position)],
);

/**
 * An import item's best candidates (matching.md §1 step 4), best first by `id`: the score and its
 * breakdown (`explain_json`, the matcher's `Explain`) for the review screen (3.3).
 */
export const matchCandidates = sqliteTable(
  'match_candidates',
  {
    id: integer('id').primaryKey(),
    importItemId: integer('import_item_id')
      .notNull()
      .references(() => importItems.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    title: text('title').notNull(),
    channel: text('channel'),
    album: text('album'),
    durationMs: integer('duration_ms'),
    /** `song` (an art track) or `video`. */
    resultType: text('result_type', { enum: ['song', 'video'] }).notNull(),
    score: real('score').notNull(),
    explainJson: text('explain_json').notNull(),
  },
  // An item's candidates; and the items a finished download (by its watch URL) fills.
  (t) => [
    index('match_candidates_item_idx').on(t.importItemId),
    index('match_candidates_url_idx').on(t.url),
  ],
);

/** One YouTube search's results by normalized query, for 30 days (matching.md §1 step 3). */
export const matchCache = sqliteTable('match_cache', {
  queryNorm: text('query_norm').primaryKey(),
  resultsJson: text('results_json').notNull(),
  fetchedAt: integer('fetched_at').notNull(),
});

/** Accepts and rejects per channel (matching.md §4); 3.3's review screen writes them. */
export const channelTrust = sqliteTable('channel_trust', {
  channelId: text('channel_id').primaryKey(),
  name: text('name').notNull(),
  accepted: integer('accepted').notNull().default(0),
  rejected: integer('rejected').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
});

/** Doctor findings the user set aside (phase-4 §4.8, ADR-296): a check and the finding's key. */
export const doctorIgnored = sqliteTable(
  'doctor_ignored',
  {
    check: text('check').notNull(),
    key: text('key').notNull(),
    at: integer('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.check, t.key] })],
);
