// Settings registry (architecture.md §6). The settings UI is generated from this list.
import { z } from 'zod';
import { DEFAULT_COLUMNS, TrackColumnsSchema } from './library';
import { ToolBinarySchema } from './tools';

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
}

export function defineSetting<const Id extends string, S extends z.ZodType>(
  def: SettingDef<Id, S>,
): SettingDef<Id, S> {
  return def;
}

export const settingList = [
  defineSetting({
    id: 'window.titlebar',
    schema: z.enum(['custom', 'native', 'none']),
    default: 'custom',
    scope: 'app',
    category: 'appearance',
    labelKey: 'set.titlebar.label',
    descriptionKey: 'set.titlebar.desc',
  }),
  defineSetting({
    id: 'playback.crossfadeSeconds',
    schema: z.number().min(0).max(12),
    default: 0,
    scope: 'profile',
    category: 'playback',
    labelKey: 'set.crossfade.label',
    descriptionKey: 'set.crossfade.desc',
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
    id: 'library.namingTemplate',
    schema: z.string().min(1).max(500),
    default: '{albumartist|artist}/{album}/{discprefix}{track:02} - {title}.{ext}',
    scope: 'library',
    category: 'library',
    labelKey: 'set.namingTemplate.label',
    descriptionKey: 'set.namingTemplate.desc',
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
    id: 'network.allowLocalSources',
    schema: z.boolean(),
    default: false,
    scope: 'app',
    category: 'network',
    labelKey: 'set.allowLocalSources.label',
    descriptionKey: 'set.allowLocalSources.desc',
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
    id: 'device.volumeCap',
    schema: z.number().min(0).max(1),
    default: 1,
    scope: 'device',
    category: 'output',
    labelKey: 'set.volumeCap.label',
    descriptionKey: 'set.volumeCap.desc',
  }),
] as const;

export type Setting = (typeof settingList)[number];
export type SettingId = Setting['id'];
export type SettingValue<Id extends SettingId> = z.output<Extract<Setting, { id: Id }>['schema']>;
export type SettingValues = { [Id in SettingId]: SettingValue<Id> };

export const settingById: ReadonlyMap<string, Setting> = new Map(settingList.map((s) => [s.id, s]));

export function defaultSettings(): SettingValues {
  return Object.fromEntries(settingList.map((s) => [s.id, s.default])) as SettingValues;
}
