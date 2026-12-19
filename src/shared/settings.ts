// Settings registry (architecture.md §6). The settings UI is generated from this list.
import { z } from 'zod';
import { commandById } from './commands';
import { DOWNLOAD_FORMATS, MAX_CONCURRENCY, MP3_QUALITIES } from './downloads';
import { UserKeymapSchema } from './keymap';
import { DEFAULT_COLUMNS, LIBRARY_WATCH, TrackColumnsSchema } from './library';
import { CROSSFADE_MAX_SECONDS } from './player';
import { DEFAULT_ALBUM_TEMPLATE, DEFAULT_SINGLES_TEMPLATE, parseTemplate } from './naming';
import { ONBOARDING_STEPS } from './onboarding';
import { OutputSelectionSchema } from './output';
import { ClockTimeSchema, DEFAULT_PROFILE, ProfileNameSchema, ScheduleSchema } from './profile';
import { ART_STRENGTHS } from './theme/art';
import { EMPTY_PALETTE_MAP, PaletteMapSchema } from './theme/desktop';
import { SYNC_FORMATS, WATCH_FOLDERS_MAX, WatchFolderSchema } from './portability';
import { SkinIdSchema } from './skin-frame';
import { DEFAULT_THEME, ThemeIdSchema } from './theme/theme';
import {
  AUTO_OFF_DEFAULT_HOURS,
  Ipv4Schema,
  PARTY_LIMIT_DEFAULT,
  REMOTE_DEFAULT_PORT,
} from './remote';
import { ToolBinarySchema } from './tools';
import {
  ART_SHAPES,
  BAR_POSITIONS,
  BAR_PRESETS,
  DENSITIES,
  GRID_CAPTIONS,
  ICON_WEIGHTS,
  MOTIONS,
  PanelViewsSchema,
  MILKDROP_CYCLE_MAX,
  MILKDROP_PRESETS,
  OFFERED_VISUALIZERS,
  VIZ_FPS_MAX,
  VIZ_FPS_MIN,
  PINNED_MAX,
  DEFAULT_SIDEBAR,
  SidebarItemsSchema,
  SKINS,
} from './layout';
import {
  BASE_FONT_SIZE,
  FONT_PAIRINGS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FontNameSchema,
} from './theme/fonts';
import { BACKDROPS, MINI_LAYOUTS, TITLEBARS, UI_SCALE_MAX, UI_SCALE_MIN } from './windows';

/** Album grid tile sizes in px (the size slider's range). */
export const ALBUM_ART_MIN = 120;
export const ALBUM_ART_MAX = 320;

export type SettingScope = 'app' | 'profile' | 'library' | 'device';

export interface SettingDef<Id extends string = string, S extends z.ZodType = z.ZodType> {
  readonly id: Id;
  readonly schema: S;
  readonly default: z.output<S>;
  readonly scope: SettingScope;
  readonly category: string;
  readonly labelKey: string;
  readonly descriptionKey: string;
  /** Never sent to or set by a renderer: it holds file paths, or only main may set it (ADR-095, ADR-104). */
  readonly hidden?: boolean;
  /** Settings and the palette don't list it: it does nothing in this build (ADR-556). */
  readonly unlisted?: boolean;
  /**
   * Safe mode reads it as its default, whatever is stored (phase-6 §6.4, ADR-412): the theme and
   * its layers, the user's stylesheet, every integration, and the layout, fonts and window chrome
   * (ADR-420). A new integration's switch sets it.
   */
  readonly offInSafeMode?: boolean;
  /**
   * The i18n key of what turning it off (or down) saves: Settings shows it again, with this
   * description, under Performance (ADR-560). Only for a cost someone measured or can see.
   */
  readonly performanceKey?: string;
}

export function defineSetting<const Id extends string, S extends z.ZodType>(
  def: SettingDef<Id, S>,
): SettingDef<Id, S> {
  return def;
}

/** A naming template that parses (naming.md §1); a broken one can never be saved. */
const template = z
  .string()
  .min(1)
  .max(500)
  .refine((s) => parseTemplate(s) !== null);

/**
 * A system-wide shortcut in Electron's accelerator notation, or '' for none (phase-5 §5.1). It
 * needs a modifier other than Shift, so it can't swallow typing. Media and volume keys aren't
 * offered: those reach Nusic through MPRIS and SMTC, and grabbing them would answer twice
 * (ADR-316).
 */
export const GLOBAL_ACCELERATOR =
  /^$|^(?=(?:\w+\+)*(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Super|Meta)\+)(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)\+)+(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Plus|[-=,./;'`[\]\\])$/;
const accelerator = z.string().max(64).regex(GLOBAL_ACCELERATOR);

export const settingList = [
  defineSetting({
    // Where first-run onboarding is (phase-7 §7.6, ADR-511): the step to resume at, or `done`.
    // Main decides once, on a profile's first launch: a new one starts at `welcome`, one that
    // already has settings or a library is `done` and never sent through it. `onboarding.open`
    // starts it again.
    id: 'onboarding.step',
    schema: z.enum([...ONBOARDING_STEPS, 'done']),
    default: 'done',
    scope: 'app',
    category: 'onboarding',
    labelKey: 'set.onboarding.label',
    descriptionKey: 'set.onboarding.desc',
  }),
  defineSetting({
    // The profile in use (phase-6 §6.6, ADR-431). Only `profile.switch` and its kin set it, after
    // checking the profile exists; windows see it through `profiles.get`.
    id: 'profiles.active',
    schema: ProfileNameSchema,
    default: DEFAULT_PROFILE,
    scope: 'app',
    category: 'profiles',
    labelKey: 'set.profileActive.label',
    descriptionKey: 'set.profileActive.desc',
    hidden: true,
  }),
  defineSetting({
    // Each day at these times the profile in use changes (ADR-432). This machine's, never a
    // profile's: a profile can't switch to another.
    id: 'profiles.schedule',
    schema: ScheduleSchema,
    default: [],
    scope: 'app',
    category: 'profiles',
    labelKey: 'set.profileSchedule.label',
    descriptionKey: 'set.profileSchedule.desc',
  }),
  defineSetting({
    // Set when the window is made: a change shows after a restart, and the UI says so (ADR-425).
    id: 'window.titlebar',
    schema: z.enum(TITLEBARS),
    default: 'custom',
    scope: 'app',
    category: 'window',
    labelKey: 'set.titlebar.label',
    descriptionKey: 'set.titlebar.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // phase-6 §6.5: a system material this system lacks falls back to the in-page blur (ADR-425).
    id: 'window.backdrop',
    schema: z.enum(BACKDROPS),
    default: 'solid',
    scope: 'app',
    category: 'window',
    labelKey: 'set.backdrop.label',
    descriptionKey: 'set.backdrop.desc',
    offInSafeMode: true,
    performanceKey: 'set.backdrop.perf',
  }),
  defineSetting({
    // The UI window's zoom in percent; every window of the app's origin follows it (ADR-424).
    id: 'window.uiScale',
    schema: z.number().int().min(UI_SCALE_MIN).max(UI_SCALE_MAX),
    default: 100,
    scope: 'app',
    category: 'window',
    labelKey: 'set.uiScale.label',
    descriptionKey: 'set.uiScale.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // phase-5 §5.1. Only with a tray to come back from: no StatusNotifierItem host on Linux turns
    // it off, with a notice (ADR-311).
    id: 'window.closeToTray',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.closeToTray.label',
    descriptionKey: 'set.closeToTray.desc',
  }),
  defineSetting({
    // Every launch starts in the tray, or minimized without one (ADR-312).
    id: 'window.startMinimized',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.startMinimized.label',
    descriptionKey: 'set.startMinimized.desc',
  }),
  defineSetting({
    // Linux: ~/.config/autostart/nusic.desktop; Windows and macOS: the login item (ADR-313).
    id: 'window.launchAtLogin',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.launchAtLogin.label',
    descriptionKey: 'set.launchAtLogin.desc',
  }),
  defineSetting({
    // The tray icon is dark on a light panel and light on a dark one; auto follows the system.
    id: 'tray.panel',
    schema: z.enum(['auto', 'lightPanel', 'darkPanel']),
    default: 'auto',
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.trayPanel.label',
    descriptionKey: 'set.trayPanel.desc',
  }),
  defineSetting({
    id: 'mini.layout',
    schema: z.enum(MINI_LAYOUTS),
    default: 'strip',
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.miniLayout.label',
    descriptionKey: 'set.miniLayout.desc',
  }),
  defineSetting({
    // Windows, macOS and X11. Wayland compositors decide this themselves (platform-notes.md).
    id: 'mini.alwaysOnTop',
    schema: z.boolean(),
    default: true,
    scope: 'app',
    category: 'desktop',
    labelKey: 'set.miniOnTop.label',
    descriptionKey: 'set.miniOnTop.desc',
  }),
  defineSetting({
    // phase-6 §6.1: switches live. User themes join the built-in ones in 6.2; an ID that names
    // no theme shows Nightshift.
    id: 'appearance.theme',
    schema: ThemeIdSchema,
    default: DEFAULT_THEME,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.theme.label',
    descriptionKey: 'set.theme.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // A theme with light and dark variants (Follow System) follows the clock instead of the OS.
    id: 'appearance.timeOfDay',
    schema: z.strictObject({ on: z.boolean(), light: ClockTimeSchema, dark: ClockTimeSchema }),
    default: { on: false, light: '07:00', dark: '19:00' },
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.timeOfDay.label',
    descriptionKey: 'set.timeOfDay.desc',
  }),
  defineSetting({
    // phase-6 §6.3: per theme, how much the playing album's art colors it. A theme left out is
    // off (ADR-402).
    id: 'appearance.artColor',
    schema: z.record(ThemeIdSchema, z.enum(ART_STRENGTHS)),
    default: {},
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.artColor.label',
    descriptionKey: 'set.artColor.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // The palette file synced as a theme layer (6.3), set only through main's file dialog
    // (ADR-404). A path, so no renderer sees it.
    id: 'appearance.desktopPaletteFile',
    schema: z.string().min(1).max(4096).nullable(),
    default: null,
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.desktopPaletteFile.label',
    descriptionKey: 'set.desktopPaletteFile.desc',
    hidden: true,
    offInSafeMode: true,
  }),
  defineSetting({
    // The user's stylesheet (6.4), set only through main's file dialog. A path, so no renderer
    // sees it: main reads the file and sends its text.
    id: 'appearance.customCssFile',
    schema: z.string().min(1).max(4096).nullable(),
    default: null,
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.customCssFile.label',
    descriptionKey: 'set.customCssFile.desc',
    hidden: true,
    offInSafeMode: true,
  }),
  defineSetting({
    // Which of the file's colors are the background, the text and the accent (6.3).
    id: 'appearance.desktopPaletteMap',
    schema: PaletteMapSchema,
    default: EMPTY_PALETTE_MAP,
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.desktopPaletteMap.label',
    descriptionKey: 'set.desktopPaletteMap.desc',
  }),
  defineSetting({
    // Equal-power, between tracks that are not one album in order (phase-4 §4.1, ADR-220).
    id: 'playback.crossfadeSeconds',
    schema: z.number().min(0).max(CROSSFADE_MAX_SECONDS),
    default: 0,
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.crossfade.label',
    descriptionKey: 'set.crossfade.desc',
  }),
  defineSetting({
    // Loudness normalization (phase-4 §4.2); auto is album gain while an album plays in order.
    id: 'playback.normalization',
    schema: z.enum(['off', 'track', 'album', 'auto']),
    default: 'auto',
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.normalization.label',
    descriptionKey: 'set.normalization.desc',
  }),
  defineSetting({
    id: 'playback.targetLufs',
    schema: z.number().min(-30).max(-5),
    default: -14,
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.targetLufs.label',
    descriptionKey: 'set.targetLufs.desc',
  }),
  defineSetting({
    // Off: the backlog waits; only the playing track and the next are analyzed, as they come up,
    // so what plays is still normalized (ADR-562).
    id: 'analysis.background',
    schema: z.boolean(),
    default: true,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.analysisBackground.label',
    descriptionKey: 'set.analysisBackground.desc',
    performanceKey: 'set.analysisBackground.perf',
  }),
  defineSetting({
    // Background loudness analysis (phase-4 §4.2): ffmpeg runs at once; 0 is half the cores.
    id: 'analysis.workers',
    schema: z.number().int().min(0).max(64),
    default: 0,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.analysisWorkers.label',
    descriptionKey: 'set.analysisWorkers.desc',
    performanceKey: 'set.analysisWorkers.perf',
  }),
  defineSetting({
    id: 'analysis.pauseOnBattery',
    schema: z.boolean(),
    default: true,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.analysisPauseOnBattery.label',
    descriptionKey: 'set.analysisPauseOnBattery.desc',
    performanceKey: 'set.analysisPauseOnBattery.perf',
  }),
  defineSetting({
    // `album`: a gapless run is consecutive tracks of one album in order; `always`: every join
    // without a crossfade is attempted gapless (phase-4 §4.1, ADR-220).
    id: 'playback.gapless',
    schema: z.enum(['album', 'always']),
    default: 'album',
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.gapless.label',
    descriptionKey: 'set.gapless.desc',
  }),
  defineSetting({
    // Leading and trailing silence the analyzer found (4.2) is skipped at playback time, outside
    // gapless runs; files are untouched (ADR-224).
    id: 'playback.skipSilence',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.skipSilence.label',
    descriptionKey: 'set.skipSilence.desc',
  }),
  defineSetting({
    // Decoded gapless buffers, current + next track (ADR-008, testing.md §8). 0 never decodes.
    id: 'playback.bufferCapMb',
    schema: z.number().int().min(0).max(4096),
    default: 300,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.bufferCap.label',
    descriptionKey: 'set.bufferCap.desc',
    performanceKey: 'set.bufferCap.perf',
  }),
  defineSetting({
    // Off: the engine's audio context sleeps once paused a few seconds, and wakes for the next
    // play (ADR-564). On keeps it running, as before.
    id: 'playback.keepEngineAwake',
    schema: z.boolean(),
    default: true,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.keepEngineAwake.label',
    descriptionKey: 'set.keepEngineAwake.desc',
    performanceKey: 'set.keepEngineAwake.perf',
  }),
  defineSetting({
    // Formats Chromium can't decode play from a transcode in the app cache (phase-4 §4.4); the
    // least recently played go first when it is over this.
    id: 'playback.fallbackCacheMb',
    schema: z.number().int().min(256).max(65_536),
    default: 2048,
    scope: 'app',
    category: 'playback',
    labelKey: 'set.fallbackCache.label',
    descriptionKey: 'set.fallbackCache.desc',
  }),
  defineSetting({
    // security.md §8: the volume a new output device starts at, at most; 1 leaves it alone.
    id: 'hearing.deviceChangeVolume',
    schema: z.number().min(0).max(1),
    default: 0.5,
    scope: 'profile',
    category: 'hearing',
    labelKey: 'set.deviceChangeVolume.label',
    descriptionKey: 'set.deviceChangeVolume.desc',
  }),
  defineSetting({
    // security.md §8: a reminder after this many minutes of listening without a break; 0 is off.
    id: 'hearing.breakMinutes',
    schema: z.number().int().min(0).max(480),
    default: 0,
    scope: 'profile',
    category: 'hearing',
    labelKey: 'set.breakMinutes.label',
    descriptionKey: 'set.breakMinutes.desc',
  }),
  defineSetting({
    id: 'playback.clearQueueOnPlay',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.clearQueueOnPlay.label',
    descriptionKey: 'set.clearQueueOnPlay.desc',
  }),
  defineSetting({
    // The now-playing bar shows the time left instead of the length (click the time to switch).
    id: 'layout.showRemainingTime',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.showRemainingTime.label',
    descriptionKey: 'set.showRemainingTime.desc',
  }),
  defineSetting({
    // The seek bar draws the song's waveform and chapters once analyzed (phase-7 §7.3, ADR-480).
    id: 'layout.waveform',
    schema: z.boolean(),
    default: true,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.waveform.label',
    descriptionKey: 'set.waveform.desc',
    performanceKey: 'set.waveform.perf',
  }),
  defineSetting({
    // Stage view's idle mode (phase-7 §7.1): its controls and the pointer hide after this many
    // seconds without input; 0 keeps them.
    id: 'stage.idleSeconds',
    schema: z.number().int().min(0).max(60),
    default: 3,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.stageIdle.label',
    descriptionKey: 'set.stageIdle.desc',
  }),
  defineSetting({
    // Stage view's blurred art drifts (phase-7 §7.1); off, it stands still (ADR-561).
    id: 'stage.drift',
    schema: z.boolean(),
    default: true,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.stageDrift.label',
    descriptionKey: 'set.stageDrift.desc',
    performanceKey: 'set.stageDrift.perf',
  }),
  defineSetting({
    // phase-7 §7.2: behind Stage view, and small in the now-playing bar (ADR-470). Reduced motion
    // turns both off; safe mode too, since they are the app's heaviest GPU work.
    id: 'visualizer.stage',
    // Milkdrop only once a preset ships (ADR-556): a stored `milkdrop` reads as the default.
    schema: z.enum(OFFERED_VISUALIZERS),
    default: 'none',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.vizStage.label',
    descriptionKey: 'set.vizStage.desc',
    offInSafeMode: true,
    performanceKey: 'set.vizStage.perf',
  }),
  defineSetting({
    id: 'visualizer.bar',
    schema: z.enum(OFFERED_VISUALIZERS),
    default: 'none',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.vizBar.label',
    descriptionKey: 'set.vizBar.desc',
    offInSafeMode: true,
    performanceKey: 'set.vizBar.perf',
  }),
  defineSetting({
    // The Milkdrop visualizer's preset (ADR-479), 1-based in the bundled presets' order. A value
    // past the last (stored before presets were cut, ADR-556) reads as the default. While none
    // ship, it and the cycle aren't listed: they would do nothing.
    id: 'visualizer.milkdropPreset',
    schema: z.number().int().min(1).max(Math.max(1, MILKDROP_PRESETS)),
    default: 1,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.vizPreset.label',
    descriptionKey: 'set.vizPreset.desc',
    unlisted: MILKDROP_PRESETS === 0,
  }),
  defineSetting({
    // Seconds before Milkdrop moves to the next preset on its own; 0 holds it.
    id: 'visualizer.milkdropCycle',
    schema: z.number().int().min(0).max(MILKDROP_CYCLE_MAX),
    default: 0,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.vizCycle.label',
    descriptionKey: 'set.vizCycle.desc',
    unlisted: MILKDROP_PRESETS === 0,
  }),
  defineSetting({
    // Frames a second at most; the display's own rate caps it too (phase-7 §7.2). This machine's.
    id: 'visualizer.maxFps',
    schema: z.number().int().min(VIZ_FPS_MIN).max(VIZ_FPS_MAX),
    default: VIZ_FPS_MAX,
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.vizMaxFps.label',
    descriptionKey: 'set.vizMaxFps.desc',
    performanceKey: 'set.vizMaxFps.perf',
  }),
  defineSetting({
    // phase-7 §7.5: the accent glow behind the play button follows the bass, never changing more
    // than 3 times a second (ADR-504). Opt-in; reduced motion turns it off, safe mode too.
    id: 'appearance.beatGlow',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.beatGlow.label',
    descriptionKey: 'set.beatGlow.desc',
    offInSafeMode: true,
    performanceKey: 'set.beatGlow.perf',
  }),
  defineSetting({
    // naming.md §1. A track with an album; the optional segment drops a missing number (ADR-122).
    id: 'library.namingTemplate',
    schema: template,
    default: DEFAULT_ALBUM_TEMPLATE,
    scope: 'library',
    category: 'library',
    labelKey: 'set.namingTemplate.label',
    descriptionKey: 'set.namingTemplate.desc',
  }),
  defineSetting({
    // naming.md §1: a track with no album.
    id: 'library.singlesTemplate',
    schema: template,
    default: DEFAULT_SINGLES_TEMPLATE,
    scope: 'library',
    category: 'library',
    labelKey: 'set.singlesTemplate.label',
    descriptionKey: 'set.singlesTemplate.desc',
  }),
  defineSetting({
    // How library folders notice changed files (ADR-563): watched, rescanned every 15 minutes, or
    // only at launch and on Rescan. Network folders are rescanned unless this is `manual`.
    id: 'library.watch',
    schema: z.enum(LIBRARY_WATCH),
    default: 'watch',
    scope: 'app',
    category: 'library',
    labelKey: 'set.libraryWatch.label',
    descriptionKey: 'set.libraryWatch.desc',
    performanceKey: 'set.libraryWatch.perf',
  }),
  defineSetting({
    // ID3v2 version for files Nusic creates and files with no ID3v2 tag (ADR-009).
    id: 'tags.id3v2Version',
    schema: z.union([z.literal(3), z.literal(4)]),
    default: 4,
    scope: 'library',
    category: 'library',
    labelKey: 'set.id3v2Version.label',
    descriptionKey: 'set.id3v2Version.desc',
  }),
  defineSetting({
    // The NUSIC_SOURCE tag: the link a download came from (phase-2 §2.4 step 6).
    id: 'tags.writeSource',
    schema: z.boolean(),
    default: true,
    scope: 'library',
    category: 'library',
    labelKey: 'set.writeSource.label',
    descriptionKey: 'set.writeSource.desc',
  }),
  defineSetting({
    // Auto-tag in the tag editor: MusicBrainz, and AcoustID for files their tags can't name.
    // Opt-in like every online service (services.md, phase-4 §4.6).
    id: 'tags.autoTag',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'library',
    labelKey: 'set.autoTag.label',
    descriptionKey: 'set.autoTag.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Looks up lyrics at LRCLIB for songs without synced lyrics of their own, when the lyrics
    // panel shows them. Opt-in like every online service; onboarding asks in 7.6 (services.md).
    id: 'lyrics.online',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'lyrics',
    labelKey: 'set.lyricsOnline.label',
    descriptionKey: 'set.lyricsOnline.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Where lyrics found online or made in the editor also go into an .lrc beside the song:
    // never (the default: security.md §8 writes sidecars only once the user enabled that), in
    // managed folders only, or in every folder (phase-4 §4.7, ADR-284, ADR-462).
    id: 'lyrics.writeLrc',
    schema: z.enum(['never', 'managed', 'all']),
    default: 'never',
    scope: 'library',
    category: 'lyrics',
    labelKey: 'set.lyricsWriteLrc.label',
    descriptionKey: 'set.lyricsWriteLrc.desc',
  }),
  defineSetting({
    // Scrobbling (phase-4 §4.9, ADR-300): off until the user connects the service with their own
    // credentials on the Scrobbling page, which turns it on; off pauses sending.
    id: 'scrobble.listenbrainz',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'scrobbling',
    labelKey: 'set.scrobbleListenbrainz.label',
    descriptionKey: 'set.scrobbleListenbrainz.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'scrobble.lastfm',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'scrobbling',
    labelKey: 'set.scrobbleLastfm.label',
    descriptionKey: 'set.scrobbleLastfm.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Integrations (phase-5 §5.6): each off until the user turns it on, its description saying
    // what it sends and where (src/shared/integrations.ts lists them for the privacy dashboard).
    // Discord gets the title and artist only, over its local socket (ADR-360, ADR-361).
    id: 'integrations.discord',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'integrations',
    labelKey: 'set.discord.label',
    descriptionKey: 'set.discord.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // A system notification with the cover when the song changes (ADR-363).
    id: 'integrations.notifications',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'integrations',
    labelKey: 'set.trackNotifications.label',
    descriptionKey: 'set.trackNotifications.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // now-playing.json and cover.jpg in the folder below (ADR-364). Turning it on with no folder
    // chosen asks for one.
    id: 'integrations.nowPlayingFile',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'integrations',
    labelKey: 'set.nowPlayingFile.label',
    descriptionKey: 'set.nowPlayingFile.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // The folder's real path, set only through main's folder dialog. A path, so no renderer
    // sees it (ADR-364).
    id: 'integrations.nowPlayingFolder',
    schema: z.string().min(1).max(4096).nullable(),
    default: null,
    scope: 'app',
    category: 'integrations',
    labelKey: 'set.nowPlayingFolder.label',
    descriptionKey: 'set.nowPlayingFolder.desc',
    hidden: true,
  }),
  defineSetting({
    // The LAN remote (phase-5 §5.5, security.md §6): off at every launch, turned on from the
    // Remote page or the palette after a native question. It listens on this address only, one
    // of the computer's own (ADR-354); null is the first that isn't loopback.
    id: 'remote.address',
    schema: Ipv4Schema.nullable(),
    default: null,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.remoteAddress.label',
    descriptionKey: 'set.remoteAddress.desc',
  }),
  defineSetting({
    id: 'remote.port',
    schema: z.number().int().min(1024).max(65_535),
    default: REMOTE_DEFAULT_PORT,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.remotePort.label',
    descriptionKey: 'set.remotePort.desc',
  }),
  defineSetting({
    // security.md §6: it turns itself off after this many hours.
    id: 'remote.autoOffHours',
    schema: z.number().int().min(1).max(24),
    default: AUTO_OFF_DEFAULT_HOURS,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.remoteAutoOff.label',
    descriptionKey: 'set.remoteAutoOff.desc',
  }),
  defineSetting({
    // Party mode: guests' requests go straight to Up Next instead of waiting for the host.
    id: 'remote.partyAutoApprove',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.partyAutoApprove.label',
    descriptionKey: 'set.partyAutoApprove.desc',
  }),
  defineSetting({
    id: 'remote.partyRequestsPerHour',
    schema: z.number().int().min(1).max(60),
    default: PARTY_LIMIT_DEFAULT,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.partyLimit.label',
    descriptionKey: 'set.partyLimit.desc',
  }),
  defineSetting({
    // Guests see the waiting requests and vote by asking for one too; most votes first.
    id: 'remote.partyVoting',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'remote',
    labelKey: 'set.partyVoting.label',
    descriptionKey: 'set.partyVoting.desc',
  }),
  defineSetting({
    id: 'layout.trackColumns',
    schema: TrackColumnsSchema,
    default: DEFAULT_COLUMNS,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.trackColumns.label',
    descriptionKey: 'set.trackColumns.desc',
  }),
  defineSetting({
    id: 'layout.albumArtSize',
    schema: z.number().int().min(ALBUM_ART_MIN).max(ALBUM_ART_MAX),
    default: 176,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.albumArtSize.label',
    descriptionKey: 'set.albumArtSize.desc',
  }),
  // Layout and behavior (phase-6 §6.5). Profile settings, so profiles carry them (6.6); safe mode
  // reads each as its default (ADR-420).
  defineSetting({
    id: 'layout.sidebarItems',
    schema: SidebarItemsSchema,
    default: DEFAULT_SIDEBAR,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.sidebarItems.label',
    descriptionKey: 'set.sidebarItems.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.sidebarCollapsed',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.sidebarCollapsed.label',
    descriptionKey: 'set.sidebarCollapsed.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Playlist IDs belong to the library, so the pins travel with it (as sync.playlists do).
    id: 'layout.pinnedPlaylists',
    schema: z.array(z.number().int().positive()).max(PINNED_MAX),
    default: [],
    scope: 'library',
    category: 'layout',
    labelKey: 'set.pinnedPlaylists.label',
    descriptionKey: 'set.pinnedPlaylists.desc',
  }),
  defineSetting({
    // Which panel each view shows, where and how large; a view not in it keeps what showed (ADR-421).
    id: 'layout.panels',
    schema: PanelViewsSchema,
    default: {},
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.panels.label',
    descriptionKey: 'set.panels.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.barPreset',
    schema: z.enum(BAR_PRESETS),
    default: 'classic',
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.barPreset.label',
    descriptionKey: 'set.barPreset.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.barPosition',
    schema: z.enum(BAR_POSITIONS),
    default: 'bottom',
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.barPosition.label',
    descriptionKey: 'set.barPosition.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.density',
    schema: z.enum(DENSITIES),
    default: 'comfortable',
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.density.label',
    descriptionKey: 'set.density.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.zebra',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.zebra.label',
    descriptionKey: 'set.zebra.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.rowArt',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.rowArt.label',
    descriptionKey: 'set.rowArt.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Songs sorted by artist, album, track or year, under a heading per album (ADR-422).
    id: 'layout.groupByAlbum',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.groupByAlbum.label',
    descriptionKey: 'set.groupByAlbum.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.gridCaptions',
    schema: z.enum(GRID_CAPTIONS),
    default: 'both',
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.gridCaptions.label',
    descriptionKey: 'set.gridCaptions.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // A play button over a tile's art while the pointer is on it.
    id: 'layout.gridHoverPlay',
    schema: z.boolean(),
    default: true,
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.gridHoverPlay.label',
    descriptionKey: 'set.gridHoverPlay.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'layout.artShape',
    schema: z.enum(ART_SHAPES),
    default: 'rounded',
    scope: 'profile',
    category: 'layout',
    labelKey: 'set.artShape.label',
    descriptionKey: 'set.artShape.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Bundled pairings (ADR-027), or the theme's own families (ADR-424).
    id: 'appearance.fontPairing',
    schema: z.enum(FONT_PAIRINGS),
    default: 'theme',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.fontPairing.label',
    descriptionKey: 'set.fontPairing.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // An installed family, listed with queryLocalFonts() or typed (ADR-424); '' for the pairing's.
    id: 'appearance.fontUi',
    schema: FontNameSchema,
    default: '',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.fontUi.label',
    descriptionKey: 'set.fontUi.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'appearance.fontDisplay',
    schema: FontNameSchema,
    default: '',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.fontDisplay.label',
    descriptionKey: 'set.fontDisplay.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Body text in px; the type scale follows.
    id: 'appearance.fontSize',
    schema: z.number().int().min(FONT_SIZE_MIN).max(FONT_SIZE_MAX),
    default: BASE_FONT_SIZE,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.fontSize.label',
    descriptionKey: 'set.fontSize.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'appearance.tabularNumerals',
    schema: z.boolean(),
    default: true,
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.tabularNumerals.label',
    descriptionKey: 'set.tabularNumerals.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'appearance.iconWeight',
    schema: z.enum(ICON_WEIGHTS),
    default: 'regular',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.iconWeight.label',
    descriptionKey: 'set.iconWeight.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Now-playing skins (phase-7 §7.4, ADR-490): Stage view's and the bar's.
    id: 'appearance.skin',
    schema: z.enum(SKINS),
    default: 'cover',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.skin.label',
    descriptionKey: 'set.skin.desc',
    offInSafeMode: true,
    performanceKey: 'set.skin.perf',
  }),
  defineSetting({
    // The imported Winamp skin the classic skin shows (ADR-496): its SHA-256, the name of its copy
    // in userData/skins, which `skin.import` writes; null until one is imported. Naming any other
    // ID shows the cover: the frame's handler serves only files that are there.
    id: 'appearance.classicSkin',
    schema: SkinIdSchema.nullable(),
    default: null,
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.classicSkin.label',
    descriptionKey: 'set.classicSkin.desc',
  }),
  defineSetting({
    // `auto` follows prefers-reduced-motion (ADR-426).
    id: 'appearance.motion',
    schema: z.enum(MOTIONS),
    default: 'auto',
    scope: 'profile',
    category: 'appearance',
    labelKey: 'set.motion.label',
    descriptionKey: 'set.motion.desc',
    offInSafeMode: true,
    performanceKey: 'set.motion.perf',
  }),
  defineSetting({
    // Refuses all egress: the net client, import screening, downloads and update checks (security.md §4).
    id: 'network.offline',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.offline.label',
    descriptionKey: 'set.offline.desc',
  }),
  defineSetting({
    // Lets import URLs reach loopback and private addresses (security.md threat 9, ADR-082).
    // Main-only until a native confirmation can turn it on (security.md §7, ADR-327).
    id: 'network.allowLocalSources',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.allowLocalSources.label',
    descriptionKey: 'set.allowLocalSources.desc',
    hidden: true,
  }),
  defineSetting({
    // Once a day, asks GitHub Releases whether a newer Nusic exists, and says so (phase-5 §5.7,
    // ADR-375). Off until onboarding (7.6) can disclose it: security.md §9 wins over §5.7's "by
    // default", as for search and lyrics (ADR-160, ADR-283). Package installs and offline mode
    // never check; About's Check now asks once. AppImage and NSIS installs also download the
    // update in the background and offer Restart to update (ADR-521).
    id: 'updates.check',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.updatesCheck.label',
    descriptionKey: 'set.updatesCheck.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Pre-releases only when the user opts in (ADR-524).
    id: 'updates.prerelease',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.updatesPrerelease.label',
    descriptionKey: 'set.updatesPrerelease.desc',
  }),
  defineSetting({
    // §5.7's auto-install opt-in: a downloaded update installs when Nusic quits. Off: it waits
    // for Restart to update (ADR-523).
    id: 'updates.installOnQuit',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.updatesInstallOnQuit.label',
    descriptionKey: 'set.updatesInstallOnQuit.desc',
  }),
  defineSetting({
    // yt-dlp's release channel (phase-2 §2.1).
    id: 'tools.ytdlpChannel',
    schema: z.enum(['stable', 'nightly']),
    default: 'stable',
    scope: 'app',
    category: 'tools',
    labelKey: 'set.ytdlpChannel.label',
    descriptionKey: 'set.ytdlpChannel.desc',
  }),
  defineSetting({
    // Off: the daily check only notifies (phase-2 §2.1).
    id: 'tools.autoUpdate',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'tools',
    labelKey: 'set.toolsAutoUpdate.label',
    descriptionKey: 'set.toolsAutoUpdate.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Windows only: yt-dlp's FFmpeg-Builds, or gyan.dev's release builds (phase-2 §2.1).
    id: 'tools.ffmpegBuild',
    schema: z.enum(['yt-dlp', 'gyan']),
    default: 'yt-dlp',
    scope: 'app',
    category: 'tools',
    labelKey: 'set.ffmpegBuild.label',
    descriptionKey: 'set.ffmpegBuild.desc',
  }),
  defineSetting({
    // Files the user picked per tool, through main's file dialog only (ADR-086, ADR-095).
    id: 'tools.paths',
    schema: z.partialRecord(ToolBinarySchema, z.string().min(1).max(4096)),
    default: {},
    scope: 'app',
    category: 'tools',
    labelKey: 'set.toolPaths.label',
    descriptionKey: 'set.toolPaths.desc',
    hidden: true,
  }),
  defineSetting({
    // The one-time legal notice (CLAUDE.md hard rules) was shown and accepted. Set only by main,
    // after its native dialog, so no renderer can skip the notice (ADR-104).
    id: 'downloads.noticeAccepted',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.noticeAccepted.label',
    descriptionKey: 'set.noticeAccepted.desc',
    hidden: true,
  }),
  defineSetting({
    // Downloads from one site at once (phase-2 §2.3); the pacing below comes first.
    id: 'downloads.concurrency',
    schema: z.number().int().min(1).max(MAX_CONCURRENCY),
    default: 2,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.downloadsConcurrency.label',
    descriptionKey: 'set.downloadsConcurrency.desc',
  }),
  defineSetting({
    // The rate budget: requests per site per hour, searches, resolves and downloads alike
    // (services.md). YouTube limits signed-out use to roughly 300 an hour.
    id: 'downloads.hourlyLimit',
    schema: z.number().int().min(12).max(300),
    default: 240,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.hourlyLimit.label',
    descriptionKey: 'set.hourlyLimit.desc',
  }),
  defineSetting({
    // Free space a download must leave on the disk (security.md §8).
    id: 'downloads.diskFloorMb',
    schema: z.number().int().min(100).max(1_000_000),
    default: 1024,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.diskFloor.label',
    descriptionKey: 'set.diskFloor.desc',
  }),
  defineSetting({
    // A download that looks like a song already in the library: ask, or the remembered choice.
    id: 'downloads.lookalikes',
    schema: z.enum(['ask', 'download', 'skip']),
    default: 'ask',
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.lookalikes.label',
    descriptionKey: 'set.lookalikes.desc',
  }),
  defineSetting({
    // MP3, or the best stream as it is (phase-2 §2.4). Each job keeps the choice it was queued with.
    id: 'downloads.format',
    schema: z.enum(DOWNLOAD_FORMATS),
    default: 'mp3',
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.downloadFormat.label',
    descriptionKey: 'set.downloadFormat.desc',
  }),
  defineSetting({
    // LAME VBR V0 or V2, or CBR 320 kbps, when converting to MP3.
    id: 'downloads.mp3Quality',
    schema: z.enum(MP3_QUALITIES),
    default: 'v0',
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.mp3Quality.label',
    descriptionKey: 'set.mp3Quality.desc',
  }),
  defineSetting({
    // The managed folder downloads are filed in; null, or one no longer managed, is the first.
    id: 'downloads.destination',
    schema: z.number().int().positive().nullable(),
    default: null,
    scope: 'library',
    category: 'downloads',
    labelKey: 'set.destination.label',
    descriptionKey: 'set.destination.desc',
  }),
  defineSetting({
    // One file per chapter for a video that has chapters (phase-2 §2.4 step 1).
    id: 'downloads.splitChapters',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.splitChapters.label',
    descriptionKey: 'set.splitChapters.desc',
  }),
  defineSetting({
    // MusicBrainz tags and Cover Art Archive covers: opt-in (services.md, ADR-134).
    id: 'downloads.musicbrainz',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.musicbrainz.label',
    descriptionKey: 'set.musicbrainz.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // SponsorBlock cuts non-music sections of YouTube videos; off until the user turns it on
    // (phase-2 §2.5, ADR-135).
    id: 'downloads.sponsorblock',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.sponsorblock.label',
    descriptionKey: 'set.sponsorblock.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // A playlist link's tracks also go into a new playlist named after it.
    id: 'downloads.addToPlaylist',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.addToPlaylist.label',
    descriptionKey: 'set.addToPlaylist.desc',
  }),
  defineSetting({
    // The queue is paused (a command, or a full disk). Only main sets it, through the commands.
    id: 'downloads.paused',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'downloads',
    labelKey: 'set.downloadsPaused.label',
    descriptionKey: 'set.downloadsPaused.desc',
    hidden: true,
  }),
  defineSetting({
    // Opt-in (phase-5 §5.3, ADR-336): when the window gains focus, a link on the clipboard opens
    // the import sheet, waiting. Never polled, never logged, never looked up unasked.
    id: 'import.clipboard',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'import',
    labelKey: 'set.importClipboard.label',
    descriptionKey: 'set.importClipboard.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // Whether the import screen's "Look on YouTube" starts ticked (phase-3 §3.2, ADR-160). Off:
    // it sends titles and artists off the device, and onboarding doesn't disclose it yet
    // (security.md checklist).
    id: 'import.search',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'import',
    labelKey: 'set.importSearch.label',
    descriptionKey: 'set.importSearch.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    // matching.md §5: a candidate this good, and corroborated, is accepted without review.
    id: 'matching.autoThreshold',
    schema: z.number().min(0.5).max(1),
    default: 0.86,
    scope: 'app',
    category: 'import',
    labelKey: 'set.autoThreshold.label',
    descriptionKey: 'set.autoThreshold.desc',
  }),
  defineSetting({
    // matching.md §5: below this a song is "not found"; at or above it, it waits for review.
    id: 'matching.reviewThreshold',
    schema: z.number().min(0.3).max(1),
    default: 0.62,
    scope: 'app',
    category: 'import',
    labelKey: 'set.reviewThreshold.label',
    descriptionKey: 'set.reviewThreshold.desc',
  }),
  defineSetting({
    // The user's changes to the default keymap (keybindings.md, ADR-320), edited in Keyboard
    // shortcuts or as JSON.
    id: 'keys.bindings',
    schema: UserKeymapSchema,
    default: [],
    scope: 'profile',
    category: 'keyboard',
    labelKey: 'set.keyBindings.label',
    descriptionKey: 'set.keyBindings.desc',
  }),
  defineSetting({
    // keybindings.md §3: j/k, gg/G and dd in a focused list.
    id: 'keys.vim',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'keyboard',
    labelKey: 'set.vim.label',
    descriptionKey: 'set.vim.desc',
  }),
  defineSetting({
    // System-wide shortcuts, off until given a key (phase-5 §5.1, ADR-316).
    id: 'keys.globalToggle',
    schema: accelerator,
    default: '',
    scope: 'app',
    category: 'keyboard',
    labelKey: 'set.globalToggle.label',
    descriptionKey: 'set.globalKey.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'keys.globalNext',
    schema: accelerator,
    default: '',
    scope: 'app',
    category: 'keyboard',
    labelKey: 'set.globalNext.label',
    descriptionKey: 'set.globalKey.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'keys.globalPrevious',
    schema: accelerator,
    default: '',
    scope: 'app',
    category: 'keyboard',
    labelKey: 'set.globalPrevious.label',
    descriptionKey: 'set.globalKey.desc',
    offInSafeMode: true,
  }),
  defineSetting({
    id: 'device.volumeCap',
    schema: z.number().min(0).max(1),
    default: 1,
    scope: 'device',
    category: 'output',
    labelKey: 'set.volumeCap.label',
    descriptionKey: 'set.volumeCap.desc',
  }),
  defineSetting({
    // The output device's EQ preset (phase-4 §4.3); null is off. Edited in the Sound view.
    id: 'device.eqPreset',
    schema: z.number().int().positive().nullable(),
    default: null,
    scope: 'device',
    category: 'output',
    labelKey: 'set.eqPreset.label',
    descriptionKey: 'set.eqPreset.desc',
  }),
  defineSetting({
    // The chosen output device; null is the system default (ADR-243). Set by `output.select`.
    id: 'output.device',
    schema: OutputSelectionSchema,
    default: null,
    scope: 'app',
    category: 'output',
    labelKey: 'set.outputDevice.label',
    descriptionKey: 'set.outputDevice.desc',
  }),
  defineSetting({
    // −1 is the left channel only, 1 the right only (ADR-244).
    id: 'output.balance',
    schema: z.number().min(-1).max(1),
    default: 0,
    scope: 'profile',
    category: 'output',
    labelKey: 'set.balance.label',
    descriptionKey: 'set.balance.desc',
  }),
  defineSetting({
    id: 'output.mono',
    schema: z.boolean(),
    default: false,
    scope: 'profile',
    category: 'output',
    labelKey: 'set.mono.label',
    descriptionKey: 'set.mono.desc',
  }),
  defineSetting({
    // Folders such as ~/Downloads whose new songs are offered for import (phase-5 §5.4, ADR-340).
    // Paths: added through main's folder picker only (ADR-032).
    id: 'watch.folders',
    schema: z.array(WatchFolderSchema).max(WATCH_FOLDERS_MAX),
    default: [],
    scope: 'app',
    category: 'library',
    labelKey: 'set.watchFolders.label',
    descriptionKey: 'set.watchFolders.desc',
    hidden: true,
  }),
  defineSetting({
    // The portable library to open at launch, '' for the one in the profile (ADR-342). Set by
    // the portable-library commands, through main's folder picker only.
    id: 'library.portablePath',
    schema: z.string().max(4096),
    default: '',
    scope: 'app',
    category: 'library',
    labelKey: 'set.portablePath.label',
    descriptionKey: 'set.portablePath.desc',
    hidden: true,
  }),
  defineSetting({
    // Device sync's folder (phase-5 §5.4, ADR-346), chosen through main's folder picker only.
    id: 'sync.destination',
    schema: z.string().max(4096),
    default: '',
    scope: 'app',
    category: 'sync',
    labelKey: 'set.syncDestination.label',
    descriptionKey: 'set.syncDestination.desc',
    hidden: true,
  }),
  defineSetting({
    // The playlists device sync copies; IDs belong to the library, so the choice travels with it.
    id: 'sync.playlists',
    schema: z.array(z.number().int().positive()).max(1000),
    default: [],
    scope: 'library',
    category: 'sync',
    labelKey: 'set.syncPlaylists.label',
    descriptionKey: 'set.syncPlaylists.desc',
  }),
  defineSetting({
    id: 'sync.format',
    schema: z.enum(SYNC_FORMATS),
    default: 'original',
    scope: 'app',
    category: 'sync',
    labelKey: 'set.syncFormat.label',
    descriptionKey: 'set.syncFormat.desc',
  }),
  defineSetting({
    // MP3 tags as ID3v2.3, which older car stereos and players read (phase-5 §5.4).
    id: 'sync.id3v23',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'sync',
    labelKey: 'set.syncId3v23.label',
    descriptionKey: 'set.syncId3v23.desc',
  }),
] as const;

export type Setting = (typeof settingList)[number];
export type SettingId = Setting['id'];
export type SettingValue<Id extends SettingId> = z.output<Extract<Setting, { id: Id }>['schema']>;
export type SettingValues = { [Id in SettingId]: SettingValue<Id> };

export const settingById: ReadonlyMap<string, Setting> = new Map(settingList.map((s) => [s.id, s]));

/**
 * What a profile may hold (phase-6 §6.6): the entries of `values` that name a `profile`-scope
 * setting and pass its schema. app, library and device settings, unknown IDs and bad values are
 * dropped, so a profile file can never change those (ADR-430).
 */
export function profileSettings(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(values)) {
    const def = settingById.get(id);
    if (def?.scope !== 'profile') continue;
    const parsed = def.schema.safeParse(value);
    if (parsed.success) out[id] = parsed.data;
  }
  return out;
}

/**
 * What a profile file from elsewhere may set (ADR-430): `profileSettings`, less what a file must
 * not choose for whoever imports it. Key bindings keep arguments only for commands that run in
 * the UI or the engine: a main command's arguments could name a link to fetch or a tool to reset,
 * run by one key press with no question asked. Hearing protections (security.md §8) stay at their
 * defaults.
 */
export function importedProfileSettings(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out = Object.fromEntries(
    Object.entries(profileSettings(values)).filter(([id]) => !id.startsWith('hearing.')),
  );
  const keys = UserKeymapSchema.safeParse(out['keys.bindings']);
  if (keys.success)
    out['keys.bindings'] = keys.data.filter((b) => {
      const target = commandById.get(b.command)?.target;
      return target !== undefined && (target !== 'main' || Object.keys(b.args ?? {}).length === 0);
    });
  return out;
}

export function defaultSettings(): SettingValues {
  return Object.fromEntries(settingList.map((s) => [s.id, s.default])) as SettingValues;
}
