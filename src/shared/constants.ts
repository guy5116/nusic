// Every product name, scheme and well-known file name lives here (CLAUDE.md).
// Never hardcode these anywhere else. This file must stay plain, erasable TypeScript:
// build scripts import it directly through Node's type stripping.

export const APP_NAME = 'Nusic';
export const APP_SLUG = 'nusic';
export const TAGLINE = 'The new way to listen to music';

// Maintainer decision #1 (docs/STATUS.md): owner taken from the git remote, pending confirmation.
export const APP_OWNER = 'guy5116';
export const APP_ID = `io.github.${APP_OWNER}.${APP_SLUG}`;
export const REPO_URL = `https://github.com/${APP_OWNER}/${APP_SLUG}`;

export const SCHEME_APP = 'nusic-app';
export const APP_HOST = 'nusic';
export const APP_ORIGIN = `${SCHEME_APP}://${APP_HOST}`;
export const SCHEME_MEDIA = 'nusic-media';
export const SCHEME_VIZ = 'nusic-viz';
/** The Milkdrop frame's origin: an iframe in the UI, never the UI's own origin (security.md §2). */
export const VIZ_HOST = 'viz';
export const VIZ_ORIGIN = `${SCHEME_VIZ}://${VIZ_HOST}`;
/** The classic-skin frame's origin (Webamp, ADR-495): the viz scheme, its own host and site. */
export const SKIN_HOST = 'skin';
export const SKIN_ORIGIN = `${SCHEME_VIZ}://${SKIN_HOST}`;
/** A Winamp classic skin, imported into `userData/skins` (ADR-496). */
export const CLASSIC_SKIN_EXT = '.wsz';
export const SCHEME_DEEPLINK = 'nusic';

export const THEME_PACK_EXT = '.nusictheme';
/** An exported profile: its profile-scope settings as JSON (phase-6 §6.6, ADR-430). */
export const PROFILE_EXT = '.nusicprofile';
/** The full app-data archive (phase-5 §5.7, ADR-371). */
export const BACKUP_EXT = '.nusicbackup';
export const PORTABLE_LIBRARY_DIR = '.nusic';
/** Device sync's record, in the device folder, of the files it wrote there (ADR-346). */
export const SYNC_STATE_FILE = '.nusic-sync.json';
export const DEFAULT_MANAGED_DIR_NAME = 'Nusic';
/** A file being written beside its final name: the scanner never indexes one. */
export const TEMP_FILE_PREFIX = '.nusic-tmp-';
/** Exactly what the tagger names its temp copy (`.nusic-tmp-<uuid>-<name>`): the only files Nusic deletes on its own. */
export const TEMP_FILE_RE = /^\.nusic-tmp-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-./;

export const MINI_WINDOW_TITLE = 'Nusic Mini';
export const READY_SENTINEL = 'NUSIC_READY';

/**
 * The AcoustID application key: a public identifier apps embed (services.md §2). The maintainer
 * registers it; while it is empty, fingerprint lookups are unavailable (ADR-275).
 */
export const ACOUSTID_KEY: string = '';

/**
 * Discord's public application ID for Rich Presence (services.md §2: an identifier apps embed).
 * The maintainer creates the Discord application; while this is empty, the Discord setting is
 * shown as unavailable and nothing connects (ADR-360).
 */
export const DISCORD_APP_ID: string = '';
