// What plays, passed on to the integrations the user turned on (phase-5 §5.6): Discord's activity
// (ADR-361), a notification when the song changes (ADR-363) and the now-playing file (ADR-364).
// Main calls `update` whenever what plays may have changed; each integration acts only on a
// change it cares about.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Notification } from 'electron';
import { t } from '../../shared/i18n';
import type { NetworkService } from '../../shared/integrations';
import { settingById } from '../../shared/settings';
import { writeFileAtomic } from '../util/atomic';
import type { DesktopNotice } from '../net/dbus';
import { activityFor, type Presence } from '../net/discord';
import { statusWriter } from '../status';
import { stopped, type NowPlayingWriter } from './now-playing-file';

/**
 * A network service's name, what it sends, and where the user changes it (ADR-544). Here, not in
 * shared/integrations.ts: E2E specs import that, and it must not load the settings registry.
 */
export function serviceText(s: NetworkService): {
  nameKey: string;
  sendsKey: string;
  view: string;
} {
  if (s.page) return s.page;
  const def = s.setting === undefined ? undefined : settingById.get(s.setting);
  return {
    nameKey: def?.labelKey ?? s.id,
    sendsKey: def?.descriptionKey ?? s.id,
    view: `settings/${(s.setting ?? '').replaceAll('.', '/')}`,
  };
}

export interface Playing {
  trackId: number | null;
  playing: boolean;
  title: string | null;
  artist: string | null;
  album: string | null;
  /** The title is only the file's name: the song has no title tag (the library falls back to it). */
  titleIsFileName: boolean;
  /** The cover's hash, once its thumbnails exist. */
  art: string | null;
  /** Seconds. */
  position: number;
  /** Seconds; 0 when unknown. */
  duration: number;
}

export interface TrackNotice {
  trackId: number;
  title: string;
  body: string;
  art: string | null;
}

type IntegrationSetting =
  'integrations.discord' | 'integrations.notifications' | 'integrations.nowPlayingFile';

export interface IntegrationsDeps {
  on(id: IntegrationSetting): boolean;
  /** Null without a Discord application ID: nothing connects (ADR-360). */
  presence: Pick<Presence, 'set' | 'stop'> | null;
  /** Null where the system has no notifications. */
  notify: ((n: TrackNotice) => void) | null;
  /** A Nusic window has focus: the user sees the song change. */
  focused(): boolean;
  file: Pick<NowPlayingWriter, 'write' | 'reset'>;
  now(): number;
}

export type Integrations = ReturnType<typeof createIntegrations>;

export function createIntegrations(deps: IntegrationsDeps) {
  let latest: Playing | null = null;
  /** The song a notification was last considered for. */
  let noticed: number | null = null;

  const fileWriter = (): ReturnType<typeof statusWriter> =>
    statusWriter((s) => {
      const p = latest;
      if (!p || !deps.on('integrations.nowPlayingFile')) return;
      if (s.trackId === null) {
        deps.file.write(stopped(s.at), null);
        return;
      }
      deps.file.write(
        {
          version: 1,
          state: s.playing ? 'playing' : 'paused',
          title: s.title,
          artist: s.artist,
          album: p.album,
          duration: s.duration,
          position: Math.max(0, s.position),
          updatedAt: s.at,
        },
        p.art,
      );
    });
  let file = fileWriter();
  /** statusWriter doesn't compare these: a tag edit or a cover arriving mid-song is written too. */
  let fileExtra = '';

  function update(p: Playing): void {
    latest = p;
    const extra = JSON.stringify([p.album, p.art]);
    if (extra !== fileExtra) {
      fileExtra = extra;
      file = fileWriter();
    }
    const has = p.trackId !== null;
    if (deps.presence) {
      if (deps.on('integrations.discord'))
        deps.presence.set(has && p.playing ? activityFor(p) : null);
      else deps.presence.stop();
    }
    if (has && p.playing && p.trackId !== noticed) {
      noticed = p.trackId;
      if (deps.on('integrations.notifications') && deps.notify && !deps.focused())
        deps.notify({
          trackId: p.trackId ?? 0,
          title: p.title ?? t('player.unknownTrack'),
          body:
            p.artist && p.album
              ? t('notification.track', { artist: p.artist, album: p.album })
              : (p.artist ?? p.album ?? ''),
          art: p.art,
        });
    }
    file(
      {
        trackId: p.trackId,
        playing: p.playing,
        title: p.title,
        artist: p.artist,
        position: p.position,
        duration: p.duration,
      },
      deps.now(),
    );
  }

  return {
    update,
    /** An integration's setting, or the now-playing folder, changed. */
    settingChanged(id: string): void {
      if (id === 'integrations.nowPlayingFolder') deps.file.reset();
      if (id === 'integrations.nowPlayingFile' || id === 'integrations.nowPlayingFolder') {
        // Turned off: the file says nothing plays any more, then is left alone.
        if (id === 'integrations.nowPlayingFile' && !deps.on(id))
          deps.file.write(stopped(deps.now()), null);
        file = fileWriter(); // on: written afresh below
      }
      if (latest) update(latest);
    },
  };
}

/**
 * Covers as JPEGs (made by the tasks window) for notifications, in `dir` under userData's cache.
 * The newest two stay; whatever an earlier run left is cleared on first use.
 */
export function notificationArt(
  dir: string,
  jpeg: (hash: string) => Promise<Uint8Array | null>,
): (hash: string) => Promise<string | null> {
  const kept: string[] = [];
  let cleared: Promise<void> | null = null;
  return async (hash) => {
    cleared ??= rm(dir, { recursive: true, force: true });
    await cleared;
    const file = join(dir, `${hash}.jpg`);
    if (!kept.includes(hash)) {
      const bytes = await jpeg(hash);
      if (!bytes) return null;
      await mkdir(dir, { recursive: true });
      await writeFileAtomic(file, bytes);
      kept.push(hash);
      for (const old of kept.splice(0, Math.max(0, kept.length - 2)))
        await rm(join(dir, `${old}.jpg`), { force: true });
    }
    return pathToFileURL(file).href;
  };
}

/** Text for a notification: no control characters (a NUL would break the D-Bus message). */
const plain = (s: string): string =>
  s.replace(/\p{Cc}/gu, (c) => (c === '\t' || c === '\n' ? c : ''));

/** Freedesktop notification bodies may hold markup: a title's `<` or `&` is shown, not read. */
const markupText = (s: string): string =>
  plain(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Text and attribute values for a Windows toast: escaped, and only characters XML allows. */
const xmlText = (s: string): string =>
  s
    .replace(/[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu, (c) => ('\t\n\r'.includes(c) ? c : ''))
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

/** A quiet Windows toast with the cover as its logo, from a file the toast host reads itself. */
export function toastXml(title: string, body: string, image: string | null): string {
  const logo = image ? `<image placement="appLogoOverride" src="${xmlText(image)}"/>` : '';
  return `<toast><visual><binding template="ToastGeneric"><text>${xmlText(title)}</text><text>${xmlText(body)}</text>${logo}</binding></visual><audio silent="true"/></toast>`;
}

export interface NotifierDeps {
  platform: NodeJS.Platform;
  appName: string;
  desktopEntry: string;
  /** A JPEG of this cover in the app's cache, as a file:// URL, or null. */
  artUrl(hash: string): Promise<string | null>;
  /** The song playing now: a notice for an earlier one is dropped. */
  current(): number | null;
  open(): void;
  /** Linux: Notify on the session bus (`desktopNotify`); resolves with the notification's ID. */
  busNotify(n: DesktopNotice): Promise<number | null>;
}

/**
 * Shows track notices as system notifications: quiet (no sound, normal urgency), each replacing the
 * last, through the system's own notification service, so its do-not-disturb mode applies
 * (Electron has no call to ask for it, ADR-363). The cover is a JPEG the tasks window made, which
 * the notification server or Windows' toast host opens itself: main never decodes it, and
 * `nativeImage` is never given it (ADR-015). On Linux the notice goes straight to the session
 * bus with the cover as an image-path hint; on Windows it is a toast whose XML names the file;
 * on macOS (best effort) it has no cover.
 */
export function systemNotifier(deps: NotifierDeps): ((n: TrackNotice) => void) | null {
  if (deps.platform !== 'linux' && !Notification.isSupported()) return null;
  let shown: Notification | null = null;
  let lastId = 0;
  return (n) => {
    void (n.art ? deps.artUrl(n.art).catch(() => null) : Promise.resolve(null)).then(
      async (image) => {
        if (deps.current() !== n.trackId) return;
        if (deps.platform === 'linux') {
          const id = await deps.busNotify({
            appName: deps.appName,
            replacesId: lastId,
            summary: plain(n.title),
            body: markupText(n.body),
            image,
            desktopEntry: deps.desktopEntry,
          });
          if (id !== null) lastId = id;
          return;
        }
        shown?.close();
        const note = new Notification({
          title: n.title,
          body: n.body,
          silent: true,
          ...(deps.platform === 'win32' ? { toastXml: toastXml(n.title, n.body, image) } : {}),
        });
        note.on('click', () => {
          deps.open();
        });
        note.show();
        shown = note;
      },
    );
  };
}
