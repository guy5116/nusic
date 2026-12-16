// Settings registry (architecture.md §6). The settings UI is generated from this list.
import { z } from 'zod';

export type SettingScope = 'app' | 'profile' | 'library' | 'device';

export interface SettingDef<Id extends string = string, S extends z.ZodType = z.ZodType> {
  readonly id: Id;
  readonly schema: S;
  readonly default: z.output<S>;
  readonly scope: SettingScope;
  readonly category: string;
  readonly labelKey: string;
  readonly descriptionKey: string;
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
    id: 'library.namingTemplate',
    schema: z.string().min(1).max(500),
    default: '{albumartist|artist}/{album}/{discprefix}{track:02} - {title}.{ext}',
    scope: 'library',
    category: 'library',
    labelKey: 'set.namingTemplate.label',
    descriptionKey: 'set.namingTemplate.desc',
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
