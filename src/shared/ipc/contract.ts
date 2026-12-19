// The one typed IPC contract (architecture.md §4). Preload APIs are generated from it, and main
// validates every request against it. `windows` is each channel's per-window allowlist.
import { z } from 'zod';
import {
  ArtIdSchema,
  ArtResultSchema,
  CoverHashSchema,
  CoverResultSchema,
  SwatchResultSchema,
} from '../covers';
import { CheckIdSchema, DoctorSummarySchema, FINDINGS_LISTED, FindingSchema } from '../doctor';
import { DownloadJobSchema, LOG_KEPT, QueueStateSchema } from '../downloads';
import { FindResultsSchema } from '../find';
import { PreviewSchema, URL_MAX } from '../import';
import { LinkInfoSchema, ProvenanceSchema } from '../linked';
import { LyricsViewSchema } from '../lyrics';
import { DEVICES_MAX, OutputApplySchema, OutputDeviceSchema, OutputViewSchema } from '../output';
import { DraftSchema, SESSIONS_LISTED, SessionRowSchema } from '../playlist-import';
import { PortabilityStateSchema } from '../portability';
import { ProfilesViewSchema } from '../profile';
import { RemotePairingSchema, RemoteStatusSchema } from '../remote';
import { ReviewItemSchema, ReviewListSchema, ReviewThumbsSchema } from '../review';
import {
  AlbumDetailSchema,
  AlbumRowSchema,
  ArtistDetailSchema,
  ArtistRowSchema,
  FolderRootSchema,
  GenreRowSchema,
  ListSourceSchema,
  PlaylistDetailSchema,
  PlaylistRowSchema,
  SearchResultSchema,
  TrackRowSchema,
} from '../library';
import {
  CONTEXT_MAX,
  DeckReportSchema,
  DeckStateSchema,
  MediaActionSchema,
  QueueEntrySchema,
  QueueSnapshotSchema,
  NextSchema,
  PlayItemSchema,
  TrackMetaSchema,
  TrackSummarySchema,
  WaveformSchema,
} from '../player';
import type { Result } from '../result';
import { IssueReasonSchema } from '../scanner-protocol';
import { ScrobbleStatusSchema, SignInSchema } from '../scrobble';
import { SmartRulesSchema } from '../smart';
import { ListenBrainzPlaylistsSchema } from '../sources';
import { SpotifyPlaylistsSchema, SpotifySignInSchema, SpotifyStatusSchema } from '../spotify';
import { HistoryStateSchema } from '../history';
import { RewindImagesSchema, RewindSchema, YearSchema } from '../rewind';
import { StatsPeriodSchema, StatsSchema } from '../stats';
import {
  AcoustidStateSchema,
  EDIT_MAX,
  EditTrackSchema,
  LOOKUP_MAX,
  TagChangesSchema,
  TagValuesSchema,
} from '../tag-edit';
import { SwatchesSchema } from '../theme/art';
import { ThemeCssSchema, UserCssSchema } from '../theme/css';
import { DesktopPaletteSchema } from '../theme/desktop';
import { ThemeFileSchema, ThemeIdSchema } from '../theme/theme';
import { ToolsStatusSchema } from '../tools';
import { BACKDROPS, TITLEBARS, type WindowKind } from '../windows';

interface RequestDef {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly windows: readonly WindowKind[];
}

interface EventDef {
  readonly payload: z.ZodType;
  readonly windows: readonly WindowKind[];
}

const empty = z.object({});
const id = z.string().min(1).max(100);
const dbId = z.number().int().positive();

export const AppInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  electron: z.string(),
  chrome: z.string(),
  node: z.string(),
  platform: z.string(),
  flavor: z.enum(['dev', 'release', 'e2e']),
  /** Started in safe mode (phase-6 §6.4): default theme, no custom CSS, integrations off. */
  safeMode: z.boolean(),
  /** The UI window's chrome as made, and the backdrops this system draws (ADR-425). */
  window: z.object({
    titlebar: z.enum(TITLEBARS),
    backdrop: z.enum(BACKDROPS),
    backdrops: z.array(z.enum(BACKDROPS)).max(BACKDROPS.length),
  }),
});

const int = z.number().int();

export const ScanProgressSchema = z.object({
  rootId: int,
  phase: z.enum(['walking', 'parsing', 'done', 'failed']),
  done: int,
  total: int,
});

/** A library folder as the UI sees it. `path` is for display only (home shown as `~`). */
export const RootInfoSchema = z.object({
  id: int,
  name: z.string(),
  path: z.string(),
  mode: z.enum(['managed', 'watched', 'portable']),
  tracks: int,
  missing: int,
  issues: int,
  /** Files whose songs were removed from the library: scans leave them out (ADR-200). */
  removed: int,
  available: z.boolean(),
  watch: z.enum(['native', 'periodic', 'off']),
  /** Why a root is checked on a timer, or (`setting`) not watched at all (ADR-563). */
  watchReason: z.enum(['network', 'limit', 'setting']).nullable(),
  scan: ScanProgressSchema.nullable(),
  /** The last scan gave up after repeated scanner crashes. */
  scanFailed: z.boolean(),
  lastScan: z
    .object({
      at: int,
      ms: int,
      total: int,
      added: int,
      updated: int,
      moved: int,
      missing: int,
      failed: int,
      changes: int,
    })
    .nullable(),
});

export const AnalysisStatusSchema = z.object({
  done: int,
  pending: int,
  failed: int,
  running: int,
  workers: int,
  /**
   * `battery`: paused on battery power; `tool`: ffmpeg is missing or refused; `upNext`: the
   * backlog is off and nothing about to play needs analysis (ADR-562).
   */
  state: z.enum(['idle', 'running', 'battery', 'tool', 'upNext']),
});

export const DiagnosticsSchema = z.object({
  versions: AppInfoSchema,
  secrets: z.object({ backend: z.string(), weak: z.boolean(), unreadable: z.boolean() }),
  db: z.object({
    schemaVersion: z.number().int(),
    minAppVersion: z.string(),
    tracks: z.number().int(),
    albums: z.number().int(),
    artists: z.number().int(),
    sizeBytes: z.number().int(),
    journalMode: z.string(),
    backups: z.number().int(),
  }),
  library: z.object({
    roots: int,
    watched: int,
    /** Roots rescanned on a timer instead of watched, and why (phase-1 §1.1). */
    periodic: z.array(
      z.object({ name: z.string(), reason: z.enum(['network', 'limit', 'setting']) }),
    ),
    /** Covers by thumbnail state (phase-1 §1.2). */
    covers: z.object({ ready: int, pending: int, failed: int }),
  }),
  /** Loudness analysis progress over present tracks (phase-4 §4.2). */
  analysis: AnalysisStatusSchema,
  /** The newest warnings and errors logged this session, redacted, first line each (§5.7). */
  errors: z.array(z.string().max(500)).max(50),
});

/** How this copy was installed (ADR-375): what the update check may do. */
export const INSTALL_KINDS = ['appimage', 'nsis', 'portable', 'mac', 'package', 'dev'] as const;
export const UpdatesViewSchema = z.object({
  kind: z.enum(INSTALL_KINDS),
  lastCheck: int.nullable(),
  /** A newer version than this one, when the last check found one. */
  latest: z.string().max(50).nullable(),
  /** While that version downloads: the share received, 0–1 (ADR-521). */
  progress: z.number().min(0).max(1).nullable(),
  /** It is downloaded and checked, and waits for Restart to update. */
  ready: z.boolean(),
});

/** Network Activity rows the privacy view shows: the newest, live (ADR-377). */
export const ACTIVITY_SHOWN = 200;
const NetRowSchema = z.object({
  id: int,
  at: int,
  host: z.string().max(300),
  purpose: z.string().max(50),
  bytesOut: int,
  bytesIn: int,
  status: int.nullable(),
});
export const PrivacySchema = z.object({
  integrations: z
    .array(
      z.object({
        id: z.string(),
        nameKey: z.string(),
        sendsKey: z.string(),
        available: z.boolean(),
        on: z.boolean(),
        /** When it last connected or sent anything; null: never. */
        lastUsed: int.nullable(),
      }),
    )
    .max(20),
  /** The network services (ADR-544): as integrations, and the view where each is changed. */
  online: z
    .array(
      z.object({
        id: z.string(),
        nameKey: z.string(),
        sendsKey: z.string(),
        on: z.boolean(),
        /** When its last request went out (Network Activity), or it was last used; null: never. */
        lastUsed: int.nullable(),
        view: z.string().max(200),
      }),
    )
    .max(20),
  /** Import links may reach this network (security.md threat 9). */
  localSources: z.boolean(),
  /** Each host and purpose in Network Activity, newest first: the latest, how many, bytes. */
  services: z
    .array(
      z.object({
        host: z.string().max(300),
        purpose: z.string().max(50),
        last: int,
        count: int,
        bytesOut: int,
        bytesIn: int,
      }),
    )
    .max(ACTIVITY_SHOWN),
  activity: z.array(NetRowSchema).max(ACTIVITY_SHOWN),
});

export const NoticeSchema = z.object({
  level: z.enum(['info', 'warning', 'error']),
  messageKey: z.string(),
  /** Numbers stay numbers, so i18n picks the plural form. */
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  /** Shows an Undo button that runs `edit.undo` for this undo-log entry (phase-1 §1.6). */
  undo: z.number().int().positive().optional(),
  /** A button that runs this command, without args (an update's release page, §5.7). */
  action: z.object({ labelKey: z.string().max(100), command: z.string().max(100) }).optional(),
});

/** resources/licenses/third-party.json, written by scripts/licenses.ts. */
export const NoticesSchema = z.object({
  packages: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      license: z.string(),
      text: z.number().int().nonnegative(),
    }),
  ),
  texts: z.array(z.string()),
});

/** The user's themes (phase-6 §6.2); the built-in ones are bundled with every window. */
export const UserThemesSchema = z.object({
  themes: z
    .array(z.object({ id: ThemeIdSchema, file: ThemeFileSchema, css: ThemeCssSchema.nullable() }))
    .max(1000),
});

/** Items one drop on the window may hold, and the longest path among them. */
export const DROP_MAX = 100;
const DROP_PATH_MAX = 4096;

export const requests = {
  'app.info': { input: empty, output: AppInfoSchema, windows: ['ui', 'mini'] },
  'commands.dispatch': {
    input: z.object({ id, args: z.unknown(), origin: z.enum(['palette', 'keybinding', 'menu']) }),
    output: empty,
    windows: ['ui', 'mini'],
  },
  'settings.getAll': {
    input: empty,
    output: z.record(z.string(), z.unknown()),
    windows: ['ui', 'mini', 'engine'],
  },
  'settings.set': { input: z.object({ id, value: z.unknown() }), output: empty, windows: ['ui'] },
  /**
   * Files and folders dropped on the window. Sent by the preload's `dropFiles`, which turns the
   * page's File objects into paths. Page script can send paths too, so main trusts none: it skips
   * UNC and disguised paths, and asks natively before it reads or adds any (ADR-334).
   */
  'drop.files': {
    input: z.object({ paths: z.array(z.string().max(DROP_PATH_MAX)).min(1).max(DROP_MAX) }),
    output: empty,
    windows: ['ui'],
  },
  'settings.reset': { input: z.object({ id }), output: empty, windows: ['ui'] },
  /** The profiles and the one in use (phase-6 §6.6); later changes arrive as `profiles.changed`. */
  'profiles.get': { input: empty, output: ProfilesViewSchema, windows: ['ui'] },
  'diagnostics.get': { input: empty, output: DiagnosticsSchema, windows: ['ui'] },
  /** Integrations, local sources and Network Activity (phase-5 §5.7). */
  'privacy.get': { input: empty, output: PrivacySchema, windows: ['ui'] },
  'updates.get': { input: empty, output: UpdatesViewSchema, windows: ['ui'] },
  /** The user's themes; later changes arrive as `themes.changed`. */
  'themes.list': { input: empty, output: UserThemesSchema, windows: ['ui', 'mini'] },
  /**
   * A cover's palette for dynamic color (phase-6 §6.3): clusters of its thumbnail, extracted once
   * by the tasks window; null when it has no thumbnail or couldn't be read.
   */
  'covers.palette': {
    input: z.object({ hash: CoverHashSchema }),
    output: z.object({ swatches: SwatchesSchema.nullable() }),
    windows: ['ui', 'mini'],
  },
  /** The synced desktop palette file's colors (6.3); later changes arrive as the event. */
  'desktopPalette.get': { input: empty, output: DesktopPaletteSchema, windows: ['ui', 'mini'] },
  /** The user's stylesheet (6.4), never its path; later changes arrive as the event. */
  'customCss.get': { input: empty, output: UserCssSchema, windows: ['ui', 'mini'] },
  'about.licenses': { input: empty, output: NoticesSchema, windows: ['ui'] },
  /** The queue as the UI mirrors it; later changes arrive as `player.changed`. */
  'player.snapshot': { input: empty, output: QueueSnapshotSchema, windows: ['ui', 'mini'] },
  /** The engine's deck state: on play, pause, seek, end, error, volume, and every 5 s. */
  'player.report': { input: DeckReportSchema, output: empty, windows: ['engine'] },
  /** An OS media control action; main dispatches it with origin `mpris` or `smtc` (ADR-007). */
  'player.mediaAction': { input: MediaActionSchema, output: empty, windows: ['engine'] },
  /** The engine's `audiooutput` devices: at start and on every `devicechange` (phase-4 §4.3). */
  'output.devices': {
    input: z.object({ devices: z.array(OutputDeviceSchema).max(DEVICES_MAX) }),
    output: empty,
    windows: ['engine'],
  },
  /** The Sound view: devices, the chosen and current one, EQ presets; then `output.changed`. */
  'output.get': { input: empty, output: OutputViewSchema, windows: ['ui'] },
  /** Display metadata by track ID; unknown IDs are left out. */
  'library.trackSummaries': {
    input: z.object({ ids: z.array(z.number().int().positive()).max(500) }),
    output: z.object({ tracks: z.array(TrackSummarySchema) }),
    windows: ['ui', 'mini'],
  },
  'library.roots': {
    input: empty,
    output: z.object({ roots: z.array(RootInfoSchema), tracks: int, hasManaged: z.boolean() }),
    windows: ['ui'],
  },
  /** Watch folders, the portable library, device sync and a manifest read (phase-5 §5.4). */
  'portability.state': { input: empty, output: PortabilityStateSchema, windows: ['ui'] },
  /** The LAN remote (phase-5 §5.5): on or off, networks, paired devices, guests' requests. */
  'remote.status': { input: empty, output: RemoteStatusSchema, windows: ['ui'] },
  /** The tasks window's thumbnails (or failure) for the cover main sent it. */
  'covers.done': { input: CoverResultSchema, output: empty, windows: ['tasks'] },
  /** The tasks window's square cover for a download's thumbnail (phase-2 §2.4 step 4). */
  'art.done': { input: ArtResultSchema, output: empty, windows: ['tasks'] },
  /** The tasks window's palette of a cover thumbnail (phase-6 §6.3). */
  'swatches.done': { input: SwatchResultSchema, output: empty, windows: ['tasks'] },
  /** The tasks window's PNG of each Rewind card, for an export (ADR-515). */
  'rewind.done': { input: RewindImagesSchema, output: empty, windows: ['tasks'] },
  /** The "Couldn't import" list across active roots. */
  'library.issues': {
    input: z.object({ offset: int.min(0), limit: int.min(1).max(500) }),
    output: z.object({
      total: int,
      rows: z.array(z.object({ rootId: int, path: z.string(), reason: IssueReasonSchema })),
    }),
    windows: ['ui'],
  },
  // Browse views and search (phase-1 §1.3, ADR-060): lists are ordered track IDs; rows are
  // fetched by ID for what is on screen.
  'library.list': {
    input: z.object({ source: ListSourceSchema }),
    output: z.object({ ids: z.array(dbId), starts: z.array(int.min(0)).optional() }),
    windows: ['ui'],
  },
  'library.rows': {
    input: z.object({ ids: z.array(dbId).max(500) }),
    output: z.object({ rows: z.array(TrackRowSchema) }),
    windows: ['ui'],
  },
  /** Type-ahead: the first of `ids` whose sort key for `by` starts with `text` (ADR-066). */
  'library.find': {
    input: z.object({
      ids: z.array(dbId).max(CONTEXT_MAX),
      by: z.enum(['title', 'artist', 'album']),
      text: z.string().min(1).max(100),
    }),
    output: z.object({ id: dbId.nullable() }),
    windows: ['ui'],
  },
  'library.albums': {
    input: empty,
    output: z.object({ albums: z.array(AlbumRowSchema) }),
    windows: ['ui'],
  },
  'library.album': {
    input: z.object({ id: dbId }),
    output: z.object({ album: AlbumDetailSchema.nullable() }),
    windows: ['ui'],
  },
  'library.artists': {
    input: empty,
    output: z.object({ artists: z.array(ArtistRowSchema) }),
    windows: ['ui'],
  },
  'library.artist': {
    input: z.object({ id: dbId }),
    output: z.object({ artist: ArtistDetailSchema.nullable() }),
    windows: ['ui'],
  },
  'library.genres': {
    input: empty,
    output: z.object({ genres: z.array(GenreRowSchema) }),
    windows: ['ui'],
  },
  'library.folders': {
    input: empty,
    output: z.object({ roots: z.array(FolderRootSchema) }),
    windows: ['ui'],
  },
  'library.search': {
    input: z.object({ query: z.string().max(500) }),
    output: SearchResultSchema,
    windows: ['ui'],
  },
  /** The sidebar's playlists, in their order (phase-1 §1.6). */
  'playlists.list': {
    input: empty,
    output: z.object({ playlists: z.array(PlaylistRowSchema) }),
    windows: ['ui'],
  },
  /**
   * The tag editor's tracks with their library values; with `albums`, every track of their
   * albums too ("apply to whole album"). `acoustid` says whether auto-tag can fingerprint.
   */
  'tags.load': {
    input: z.object({ ids: z.array(dbId).min(1).max(EDIT_MAX), albums: z.boolean() }),
    output: z.object({
      tracks: z.array(EditTrackSchema).max(EDIT_MAX),
      acoustid: AcoustidStateSchema,
    }),
    windows: ['ui'],
  },
  /** The Library Doctor (phase-4 §4.8): how many findings each check has, and its progress. */
  'doctor.summary': { input: empty, output: DoctorSummarySchema, windows: ['ui'] },
  /** One check's findings, with their songs and their proposed tag fixes. */
  'doctor.findings': {
    input: z.object({ check: CheckIdSchema }),
    output: z.object({
      findings: z.array(FindingSchema).max(FINDINGS_LISTED),
      total: z.number().int().nonnegative(),
    }),
    windows: ['ui'],
  },
  /**
   * A suspected transcode's spectrogram, made with ffmpeg when first asked for (ADR-292): its
   * `nusic-media://spectrum/` ID, and the sample rate its top edge is half of. Null: none could be made.
   */
  'doctor.spectrum': {
    input: z.object({ trackId: dbId }),
    output: z
      .object({ id: z.string().regex(/^\d+-\d+$/), sampleRate: z.number().int().positive() })
      .nullable(),
    windows: ['ui'],
  },
  /** The lyrics panel: a song's lyrics; may start an LRCLIB lookup (phase-4 §4.7, ADR-283). */
  'lyrics.get': {
    input: z.object({ trackId: dbId }),
    output: LyricsViewSchema,
    windows: ['ui'],
  },
  /** The seek bar's peaks and chapters for a track (phase-7 §7.3); `waveform.changed` follows. */
  'waveform.get': {
    input: z.object({ trackId: dbId }),
    output: WaveformSchema,
    windows: ['ui'],
  },
  /** The listening dashboard for a period, from local history only (phase-4 §4.9). */
  'stats.get': {
    input: z.object({ period: StatsPeriodSchema }),
    output: StatsSchema,
    windows: ['ui'],
  },
  /** A year in review (phase-7 §7.6): the year asked for, or the newest with plays. */
  'rewind.get': {
    input: z.object({ year: YearSchema.optional() }),
    output: RewindSchema,
    windows: ['ui'],
  },
  /** Imported listening history and the import under way (3.7); then `history.changed`. */
  'history.list': { input: empty, output: HistoryStateSchema, windows: ['ui'] },
  /** Each scrobbling service's state; later changes arrive as `scrobble.changed`. */
  'scrobble.status': { input: empty, output: ScrobbleStatusSchema, windows: ['ui'] },
  /**
   * Connects a scrobbling service with the user's own credentials, which main keeps in the
   * secret store only (ADR-300). Last.fm then waits for the user to allow access in the browser.
   */
  'scrobble.signIn': { input: SignInSchema, output: empty, windows: ['ui'] },
  /** Spotify import's connection (phase-3 §3.4); later changes arrive as `spotify.changed`. */
  'spotify.status': { input: empty, output: SpotifyStatusSchema, windows: ['ui'] },
  /**
   * Connects Spotify with the user's own Client ID (or the stored one), which main keeps in the
   * secret store only, then opens Spotify's sign-in in the browser (ADR-181, ADR-182).
   */
  'spotify.signIn': { input: SpotifySignInSchema, output: empty, windows: ['ui'] },
  /** The connected account's playlists, for the picker. */
  'spotify.playlists': { input: empty, output: SpotifyPlaylistsSchema, windows: ['ui'] },
  /** The ListenBrainz account connected for scrobbling: its playlists, for import (3.5). */
  'listenbrainz.playlists': {
    input: empty,
    output: ListenBrainzPlaylistsSchema,
    windows: ['ui'],
  },
  /** Auto-tag's proposals, never written: the editor shows them in its diff (phase-4 §4.6). */
  'tags.lookup': {
    input: z.object({
      items: z
        .array(z.object({ id: dbId, values: TagValuesSchema }))
        .min(1)
        .max(LOOKUP_MAX),
    }),
    output: z.object({
      proposals: z.array(z.object({ trackId: dbId, set: TagChangesSchema })).max(LOOKUP_MAX),
    }),
    windows: ['ui'],
  },
  'playlists.get': {
    input: z.object({ id: dbId }),
    output: z.object({ playlist: PlaylistDetailSchema.nullable() }),
    windows: ['ui'],
  },
  /** A playlist's link to its source (phase-3 §3.6); null when it has none Nusic can re-check. */
  'playlists.link': {
    input: z.object({ id: dbId }),
    output: z.object({ link: LinkInfoSchema.nullable() }),
    windows: ['ui'],
  },
  /** Where a downloaded song came from: the provenance panel (phase-3 §3.6). */
  'tracks.provenance': {
    input: z.object({ id: dbId }),
    // `query`: the song's artist and title, for Find a better source.
    output: z.object({ sources: z.array(ProvenanceSchema).max(100), query: z.string().max(200) }),
    windows: ['ui'],
  },
  /** How many songs smart playlist rules match now: the rule editor's live count (§4.5). */
  'playlists.preview': {
    input: z.object({ rules: SmartRulesSchema }),
    output: z.object({ count: int }),
    windows: ['ui'],
  },
  /** A window of Up Next beyond the snapshot's first entries (ADR-063). */
  'player.upNext': {
    input: z.object({
      section: z.enum(['manual', 'upcoming']),
      offset: int.min(0),
      limit: int.min(1).max(500),
    }),
    output: z.object({ entries: z.array(QueueEntrySchema), total: int }),
    windows: ['ui'],
  },
  /** Each tool's install, health and updates (phase-2 §2.1). Paths are display-only. */
  'tools.status': { input: empty, output: ToolsStatusSchema, windows: ['ui'] },
  /** Every download job (the queue and up to 1,000 finished), and how the queue is paced. */
  'downloads.list': {
    input: empty,
    output: z.object({ jobs: z.array(DownloadJobSchema).max(10_000), queue: QueueStateSchema }),
    windows: ['ui'],
  },
  /** A job's log, or a failed look-up's by its link, redacted: what "Details" shows (§2.7). */
  'downloads.log': {
    input: z.union([
      z.object({ id: z.string().min(1).max(100) }),
      z.object({ link: z.string().min(1).max(URL_MAX) }),
    ]),
    output: z.object({ lines: z.array(z.string()).max(LOG_KEPT) }),
    windows: ['ui'],
  },
  /** Playlist-file imports, newest first (phase-3 §3.1), and the draft waiting to be confirmed. */
  'imports.list': {
    input: empty,
    output: z.object({
      sessions: z.array(SessionRowSchema).max(SESSIONS_LISTED),
      draft: DraftSchema.nullable(),
    }),
    windows: ['ui'],
  },
  /** The review queue (phase-3 §3.3): the songs waiting, a session's or every session's. */
  'review.list': {
    input: z.object({ session: id.nullable() }),
    output: ReviewListSchema,
    windows: ['ui'],
  },
  /** One waiting song beside its candidates; null once it is decided. */
  'review.item': {
    input: z.object({ id: dbId }),
    output: z.object({ item: ReviewItemSchema.nullable() }),
    windows: ['ui'],
  },
  /** Its candidates' thumbnails, through the image cache (ADR-172): slow, so asked separately. */
  'review.thumbs': {
    input: z.object({ id: dbId }),
    output: ReviewThumbsSchema,
    windows: ['ui'],
  },
} as const satisfies Record<string, RequestDef>;

export const events = {
  /** A command for the receiving window to execute (main is the dispatcher). */
  'commands.run': {
    payload: z.object({ id, args: z.unknown() }),
    windows: ['ui', 'mini', 'engine'],
  },
  'settings.changed': {
    payload: z.object({ id, value: z.unknown() }),
    windows: ['ui', 'mini', 'engine'],
  },
  'app.notice': { payload: NoticeSchema, windows: ['ui'] },
  /** A profile was switched to, made, imported or deleted. */
  'profiles.changed': { payload: ProfilesViewSchema, windows: ['ui'] },
  /** A theme was saved, imported or deleted: every user theme. */
  'themes.changed': { payload: UserThemesSchema, windows: ['ui', 'mini'] },
  /** The synced palette file changed, was chosen, stopped, or failed to read (6.3). */
  'desktopPalette.changed': { payload: DesktopPaletteSchema, windows: ['ui', 'mini'] },
  /** The user's stylesheet changed, was chosen, stopped, or was refused (6.4). */
  'customCss.changed': { payload: UserCssSchema, windows: ['ui', 'mini'] },
  'player.changed': { payload: QueueSnapshotSchema, windows: ['ui', 'mini'] },
  /** Main tells the engine which track to load; `seq` comes back in every report. */
  'player.load': {
    payload: z.object({
      seq: z.number().int().nonnegative(),
      trackId: z.number().int().positive().nullable(),
      position: z.number().nonnegative(),
      play: z.boolean(),
      /** The library's duration, which wins over the element's estimate (ADR-018). */
      durationMs: z.number().int().positive().nullable(),
      /** VBR MP3 or Vorbis: positions after a seek are approximate (ADR-018, ADR-046). */
      approximateSeek: z.boolean(),
      /** For OS media controls; null for a track the library does not know. */
      meta: TrackMetaSchema.nullable(),
      /** The track's normalization gain (phase-4 §4.2, ADR-237). */
      gainDb: PlayItemSchema.shape.gainDb,
      /** What follows, so the engine can join without asking (ADR-220). */
      next: NextSchema.nullable(),
    }),
    windows: ['engine'],
  },
  /**
   * What follows `trackId` changed (the queue or a setting), or the engine `advanced` into
   * `trackId` and gets a new `seq`. An engine no longer on `trackId` ignores it. `gainDb` is
   * `trackId`'s normalization gain, which changes mid-track only with a normalization setting
   * (ADR-237).
   */
  'player.next': {
    payload: z.object({
      seq: z.number().int().nonnegative(),
      trackId: z.number().int().positive(),
      gainDb: PlayItemSchema.shape.gainDb,
      next: NextSchema.nullable(),
    }),
    windows: ['engine'],
  },
  /**
   * Output state for a (re)started engine: restored volume and mute, the device cap, and the
   * decoded-buffer cap (ADR-008).
   */
  'player.output': {
    payload: z.object({
      volume: z.number().min(0).max(1),
      muted: z.boolean(),
      cap: z.number().min(0).max(1),
      bufferCapMb: z.number().int().nonnegative(),
      /**
       * Playback speed, sent only to a new engine: kept through an engine restart, not across
       * launches (phase-4 §4.4). Otherwise the engine's own speed stands.
       */
      speed: DeckStateSchema.shape.speed.optional(),
    }),
    windows: ['engine'],
  },
  /**
   * The sleep timer ran out (phase-4 §4.4): fade the whole mix out over `fade` seconds, then
   * pause. Null calls off a fade in progress.
   */
  'player.sleep': {
    payload: z.object({ fade: z.number().min(0).max(60).nullable() }),
    windows: ['engine'],
  },
  /** Main → engine: the output device, EQ, balance and mono (phase-4 §4.3). */
  'output.apply': { payload: OutputApplySchema, windows: ['engine'] },
  /** What `output.get` returns changed: a device, the choice, a preset or the EQ. */
  'output.changed': { payload: OutputViewSchema, windows: ['ui'] },
  'library.scan': { payload: ScanProgressSchema, windows: ['ui'] },
  /** Main → tasks window: decode these original cover bytes and make thumbnails. */
  'covers.decode': {
    payload: z.object({
      hash: CoverHashSchema,
      bytes: z.custom<Uint8Array>((b) => b instanceof Uint8Array),
    }),
    windows: ['tasks'],
  },
  /** Main → tasks window: the k-means palette of this 64 px cover thumbnail (phase-6 §6.3). */
  'covers.swatches': {
    payload: z.object({
      id: ArtIdSchema,
      bytes: z.custom<Uint8Array>((b) => b instanceof Uint8Array),
    }),
    windows: ['tasks'],
  },
  /** Main → tasks window: draw these Rewind cards as PNGs (ADR-515). */
  'rewind.render': {
    payload: z.object({ id: z.uuid(), rewind: RewindSchema }),
    windows: ['tasks'],
  },
  /** Main → tasks window: crop this thumbnail to a square JPEG for a download's cover. */
  'art.square': {
    payload: z.object({
      id: ArtIdSchema,
      bytes: z.custom<Uint8Array>((b) => b instanceof Uint8Array),
    }),
    windows: ['tasks'],
  },
  'library.changed': {
    payload: z.object({ kinds: z.array(z.enum(['tracks', 'albums', 'artists', 'playlists'])) }),
    // The mini player refetches the summary of the track it shows (a cover that arrived late).
    windows: ['ui', 'mini'],
  },
  /** The Doctor's findings or progress changed; fetch `doctor.summary` and the open check again. */
  'doctor.changed': { payload: empty, windows: ['ui'] },
  /** A song's lyrics changed (found, saved or looked for); `lyrics.get` it again. */
  'lyrics.changed': {
    payload: z.object({ trackId: z.number().int().positive() }),
    windows: ['ui'],
  },
  /** The playing song was just analyzed: `waveform.get` it again for its peaks. */
  'waveform.changed': {
    payload: z.object({ trackId: z.number().int().positive() }),
    windows: ['ui'],
  },
  /** An imported history came or went, or an import's progress moved. */
  'history.changed': { payload: HistoryStateSchema, windows: ['ui'] },
  /** A scrobbling service connected, disconnected, sent or failed to. */
  'scrobble.changed': { payload: ScrobbleStatusSchema, windows: ['ui'] },
  /** Spotify connected, signed in, expired or disconnected. */
  'spotify.changed': { payload: SpotifyStatusSchema, windows: ['ui'] },
  /** Tool status or install progress changed; fetch `tools.status` again. */
  'tools.changed': { payload: empty, windows: ['ui'] },
  /** Watch folders, offers, sync progress or a manifest changed; fetch `portability.state`. */
  'portability.changed': { payload: empty, windows: ['ui'] },
  /** The remote turned on or off, a device was paired or removed, or a request came or went. */
  'remote.changed': { payload: empty, windows: ['ui'] },
  /** A pairing link to show once as a QR code (it carries the device's token). */
  'remote.pairing': { payload: RemotePairingSchema, windows: ['ui'] },
  /** Download jobs that changed: a new state, or progress while downloading. */
  'downloads.changed': {
    payload: z.object({ jobs: z.array(DownloadJobSchema).max(10_000) }),
    windows: ['ui'],
  },
  /** The queue's pause, offline state and pacing changed. */
  'downloads.queue': { payload: QueueStateSchema, windows: ['ui'] },
  /** A link the import sheet asked about, resolved; again once its thumbnail is cached. */
  'import.previewed': { payload: PreviewSchema, windows: ['ui'] },
  /** Find music's candidates for a query; again once their thumbnails are cached. */
  'find.results': { payload: FindResultsSchema, windows: ['ui'] },
  /** A playlist file was read: its draft, or null once it is imported or discarded. */
  'imports.draft': { payload: z.object({ draft: DraftSchema.nullable() }), windows: ['ui'] },
  /** A session started, progressed or finished; the view asks `imports.list` again. */
  'imports.changed': { payload: empty, windows: ['ui'] },
  /** Main → engine: the preview deck plays this clip, or stops (null). */
  'preview.load': {
    payload: z.object({
      url: z
        .string()
        .regex(/^nusic-media:\/\/preview\/[0-9a-f]{32}$/u)
        .nullable(),
    }),
    windows: ['engine'],
  },
} as const satisfies Record<string, EventDef>;

export type Requests = typeof requests;
export type RequestChannel = keyof Requests;
export type RequestInput<C extends RequestChannel> = z.input<Requests[C]['input']>;
export type RequestOutput<C extends RequestChannel> = z.output<Requests[C]['output']>;

export type Events = typeof events;
export type EventName = keyof Events;
export type EventPayload<E extends EventName> = z.output<Events[E]['payload']>;

type DomainOf<C> = C extends `${infer D}.${string}` ? D : never;
type MethodOf<C, D extends string> = C extends `${D}.${infer M}` ? M : never;

/** The `window.nusic` API every preload exposes (filtered per window at runtime). */
export type NusicApi = {
  [D in DomainOf<RequestChannel>]: {
    [C in RequestChannel as MethodOf<C, D>]: (
      input: RequestInput<C>,
    ) => Promise<Result<RequestOutput<C>>>;
  };
} & {
  on<E extends EventName>(event: E, cb: (payload: EventPayload<E>) => void): () => void;
};

/** What the UI preload adds to `window.nusic`: dropped files go to main as paths (ADR-334). */
export interface DropApi {
  /** Null when none of the files has a path (the page made them), so nothing was sent. */
  dropFiles(files: File[]): Promise<unknown>;
}

/** IPC channel names used on the wire. */
export const EVENT_CHANNEL = 'nusic:event';
export const PORT_CHANNEL = 'nusic:engine-port';
export { PORT_MESSAGE_TYPE as PORT_MESSAGE } from '../engine-protocol';

export function channelsFor(kind: WindowKind): { requests: RequestChannel[]; events: EventName[] } {
  const allowed = (w: readonly WindowKind[]): boolean => w.includes(kind);
  return {
    requests: (Object.keys(requests) as RequestChannel[]).filter((c) =>
      allowed(requests[c].windows),
    ),
    events: (Object.keys(events) as EventName[]).filter((e) => allowed(events[e].windows)),
  };
}
