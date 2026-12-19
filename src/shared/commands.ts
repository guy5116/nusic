// Command registry metadata (architecture.md §5). Handlers live in the owning process.
import { z } from 'zod';
import { EqEditSchema, FiltersSchema, PRESET_NAME_MAX } from './eq';
import { CheckIdSchema, FINDINGS_LISTED, FIX_MAX, TrashItemSchema } from './doctor';
import { QUERY_MAX, VIDEO_ID } from './find';
import { ChosenOptionsSchema, MAX_ENTRIES, URL_MAX } from './import';
import { LinkOptionsSchema } from './linked';
import { LyricsSchema } from './lyrics';
import { ItemTargetSchema, PLAYLIST_FORMATS, PlaylistNameSchema } from './library';
import {
  CONTEXT_MAX,
  ContextSourceSchema,
  QueueKeySchema,
  RepeatSchema,
  SLEEP_MINUTES,
  SPEEDS,
} from './player';
import { CsvMappingSchema, LISTS_MAX, LOCATION_MAX, MBID, PASTE_MAX } from './playlist-import';
import { ProfileNameSchema } from './profile';
import { ScrobbleServiceSchema } from './scrobble';
import { ImportSourceSchema } from './sources';
import { SmartRulesSchema } from './smart';
import { SpotifyReadSchema } from './spotify';
import { ACCEPT_MIN } from './review';
import { YearSchema } from './rewind';
import { ART_STRENGTHS } from './theme/art';
import { ThemeFileSchema, ThemeIdSchema } from './theme/theme';
import { EDIT_MAX, TagEditSchema } from './tag-edit';
import { ToolBinarySchema, ToolInstallSchema } from './tools';
import {
  BAR_POSITIONS,
  BAR_PRESETS,
  DENSITIES,
  MILKDROP_PRESETS,
  NavItemSchema,
  PANEL_POSITIONS,
  SKINS,
} from './layout';
import { RemoteIdSchema, RemoteRoleSchema } from './remote';
import { MINI_LAYOUTS } from './windows';

export type CommandTarget = 'main' | 'engine' | 'ui';
export type CommandOrigin =
  | 'palette'
  | 'keybinding'
  | 'menu'
  | 'tray'
  | 'mini'
  | 'mpris'
  | 'smtc'
  | 'cli'
  | 'deeplink'
  | 'clipboard'
  | 'remote'
  | 'guest';

export interface CommandDef<Id extends string = string, A extends z.ZodType = z.ZodType> {
  readonly id: Id;
  readonly titleKey: string;
  readonly args: A;
  readonly target: CommandTarget;
  /** Context expression (keybindings.md §1); `always` when unconditional. */
  readonly when: string;
  readonly needsVisibleUi: boolean;
}

export function defineCommand<const Id extends string, A extends z.ZodType>(
  def: CommandDef<Id, A>,
): CommandDef<Id, A> {
  return def;
}

const none = z.object({});
/** `always` while a Milkdrop preset ships, never (`!always`) while none do (ADR-556). */
const presetsWhen = MILKDROP_PRESETS > 0 ? 'always' : '!always';
const jobId = z.object({ id: z.string().min(1).max(100) });
const nav = z.object({
  view: z
    .string()
    .regex(/^[a-z][a-z0-9-]*(\/[A-Za-z0-9_-]+)*$/)
    .max(200),
});

const trackIds = z.array(z.number().int().positive()).min(1).max(CONTEXT_MAX);
const queueKeys = z.array(QueueKeySchema).min(1).max(1000);
/** Seconds; `to` is absolute, `by` relative. */
const seek = z.union([
  z.object({ to: z.number().min(0).max(86_400) }),
  z.object({ by: z.number().min(-86_400).max(86_400) }),
]);
/** Slider value 0..1 (the engine applies the perceptual curve and the device cap). */
const volume = z.union([
  z.object({ to: z.number().min(0).max(1) }),
  z.object({ by: z.number().min(-1).max(1) }),
]);

/** Transport and queue commands (architecture.md §5, §8). */
const player = [
  defineCommand({
    id: 'playback.toggle',
    titleKey: 'cmd.playback.toggle',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playback.play',
    titleKey: 'cmd.playback.play',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playback.pause',
    titleKey: 'cmd.playback.pause',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playback.stop',
    titleKey: 'cmd.playback.stop',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playback.playTrack',
    titleKey: 'cmd.playback.playTrack',
    args: z.object({ trackId: z.number().int().positive() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.seek',
    titleKey: 'cmd.player.seek',
    args: seek,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.volume',
    titleKey: 'cmd.player.volume',
    args: volume,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.toggleMute',
    titleKey: 'cmd.player.toggleMute',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // phase-4 §4.4: pitch preserved; anything but 1× plays on the element deck (architecture.md §7).
    id: 'player.speed',
    titleKey: 'cmd.player.speed',
    args: z.object({ rate: z.literal(SPEEDS) }),
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Sets A, then B (the loop starts), then clears it.
    id: 'player.abLoop',
    titleKey: 'cmd.player.abLoop',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.sleep',
    titleKey: 'cmd.player.sleep',
    args: z.object({ minutes: z.literal(SLEEP_MINUTES) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.sleepAfterTrack',
    titleKey: 'cmd.player.sleepAfterTrack',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.sleepOff',
    titleKey: 'cmd.player.sleepOff',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.shuffle',
    titleKey: 'cmd.player.shuffle',
    /** Omitted: toggle. */
    args: z.object({ on: z.boolean().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'player.repeat',
    titleKey: 'cmd.player.repeat',
    /** Omitted: cycle off → all → one. */
    args: z.object({ mode: RepeatSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.next',
    titleKey: 'cmd.queue.next',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.previous',
    titleKey: 'cmd.queue.previous',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.clear',
    titleKey: 'cmd.queue.clear',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.playContext',
    titleKey: 'cmd.queue.playContext',
    // Activating a track in a list: the list as displayed becomes the context.
    args: z
      .object({
        source: ContextSourceSchema,
        trackIds,
        index: z.number().int().nonnegative(),
      })
      .refine((a) => a.index < a.trackIds.length),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.playNext',
    titleKey: 'cmd.queue.playNext',
    args: z.object({ trackIds }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.add',
    titleKey: 'cmd.queue.add',
    args: z.object({ trackIds }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.remove',
    titleKey: 'cmd.queue.remove',
    args: z.object({ keys: queueKeys }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'queue.move',
    titleKey: 'cmd.queue.move',
    args: z.object({
      keys: queueKeys,
      target: z.object({ key: QueueKeySchema, position: z.enum(['before', 'after']) }),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The playing track and all of Up Next, in order (ADR-077). Without a name: "Up Next, <date>".
    id: 'queue.saveAsPlaylist',
    titleKey: 'cmd.queue.saveAsPlaylist',
    args: z.object({ name: PlaylistNameSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

const playlistId = z.number().int().positive();
const itemIds = z.array(z.number().int().positive()).min(1).max(CONTEXT_MAX);

/** Manual playlists (phase-1 §1.6). Edits to items are snapshotted so `edit.undo` reverts them. */
const playlists = [
  defineCommand({
    // Opens the new playlist. Without a name: "New playlist", numbered if that is taken.
    id: 'playlist.create',
    titleKey: 'cmd.playlist.create',
    args: z.object({ name: PlaylistNameSchema.optional(), trackIds: trackIds.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.rename',
    titleKey: 'cmd.playlist.rename',
    args: z.object({ id: playlistId, name: PlaylistNameSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.duplicate',
    titleKey: 'cmd.playlist.duplicate',
    args: z.object({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Asks first, in a native dialog (security.md §7); undoable. Never touches audio files.
    id: 'playlist.delete',
    titleKey: 'cmd.playlist.delete',
    args: z.object({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Appends, or inserts at `at` (a drop between rows).
    id: 'playlist.add',
    titleKey: 'cmd.playlist.add',
    args: z.object({ id: playlistId, trackIds, at: ItemTargetSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.remove',
    titleKey: 'cmd.playlist.remove',
    args: z.object({ id: playlistId, itemIds }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.move',
    titleKey: 'cmd.playlist.move',
    args: z.object({ id: playlistId, itemIds, target: ItemTargetSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The playlist's place in the sidebar.
    id: 'playlist.reorder',
    titleKey: 'cmd.playlist.reorder',
    args: z.object({
      id: playlistId,
      target: z.object({ id: playlistId, position: z.enum(['before', 'after']) }),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // M3U8 (or JSPF) with paths relative to the file, saved where the user picks (ADR-078, ADR-374).
    id: 'playlist.export',
    titleKey: 'cmd.playlist.export',
    args: z.object({ id: playlistId, format: z.enum(PLAYLIST_FORMATS).optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A smart playlist's name and rules (phase-4 §4.5): a new one without `id`, which opens.
    id: 'playlist.saveSmart',
    titleKey: 'cmd.playlist.saveSmart',
    args: z.object({
      id: playlistId.optional(),
      name: PlaylistNameSchema,
      rules: SmartRulesSchema,
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens the rule editor for a new smart playlist; saving it is `playlist.saveSmart`.
    id: 'playlist.newSmart',
    titleKey: 'cmd.playlist.newSmart',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  // Linked playlists (phase-3 §3.6): an imported playlist re-checked on a schedule while the
  // app runs. A sync's changes are undoable playlist edits; it never touches a file.
  defineCommand({
    // Only a playlist from Spotify, YouTube Music, YouTube or SoundCloud; a channel's page is
    // followed (its uploads from now on, ADR-214).
    id: 'playlist.link',
    titleKey: 'cmd.playlist.link',
    args: z.object({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.unlink',
    titleKey: 'cmd.playlist.unlink',
    args: z.object({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.checkLink',
    titleKey: 'cmd.playlist.checkLink',
    args: z.object({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // How often it is checked, whether additions download by themselves, a follow's lengths.
    id: 'playlist.linkOptions',
    titleKey: 'cmd.playlist.linkOptions',
    args: LinkOptionsSchema.extend({ id: playlistId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // 0–5 stars, 0 for none (phase-4 §4.5). Without track IDs, the playing track.
    id: 'track.rate',
    titleKey: 'cmd.track.rate',
    args: z.object({
      trackIds: trackIds.optional(),
      rating: z.union([
        z.literal(0),
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
      ]),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // keybindings.md: Ctrl+L. Without `loved` it toggles; without track IDs, the playing track.
    id: 'track.love',
    titleKey: 'cmd.track.love',
    args: z.object({ trackIds: trackIds.optional(), loved: z.boolean().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // "Remove from library" (phase-4 §4.9): the songs leave the database; their files stay, and
    // scans leave them out (ADR-200). More than one song is confirmed natively first (ADR-201).
    id: 'track.removeFromLibrary',
    titleKey: 'cmd.track.removeFromLibrary',
    args: z.object({ trackIds }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // "Delete file…": the files go to the OS trash after a native confirmation, which offers
    // "don't download again" for downloaded songs (data-model.md §Downloads, ADR-202).
    id: 'track.deleteFile',
    titleKey: 'cmd.track.deleteFile',
    args: z.object({ trackIds }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Where a downloaded song came from (phase-3 §3.6): its source, import, match score, tool
    // and date. Without a track, the song playing.
    id: 'track.showSource',
    titleKey: 'cmd.track.showSource',
    args: z.object({ trackId: z.number().int().positive().optional() }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Its source's page in the browser (openExternalSafe). Without a track, the song playing.
    id: 'track.openSource',
    titleKey: 'cmd.track.openSource',
    args: z.object({ trackId: z.number().int().positive().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Its source link in the import sheet, to be looked up and downloaded again (ADR-216).
    // Without a track, the song playing.
    id: 'track.downloadAgain',
    titleKey: 'cmd.track.downloadAgain',
    args: z.object({ trackId: z.number().int().positive().optional() }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The tag editor's Apply (phase-4 §4.6): the edits its preview showed. Files in a folder the
    // user watches are changed only after a native confirmation that lists them (ADR-272).
    id: 'tags.apply',
    titleKey: 'cmd.tags.apply',
    args: z.object({ edits: z.array(TagEditSchema).min(1).max(EDIT_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  // The Library Doctor (phase-4 §4.8). Fixes run only from the Doctor's preview (`doctor.fix`);
  // tag fixes go through `tags.apply`. Each is undoable (data-model.md §Undo).
  defineCommand({
    // Reads new and changed files for their audio hash and seek header (ADR-291).
    id: 'doctor.check',
    titleKey: 'cmd.doctor.check',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Analyzes again the songs measured before clipping and the high band were (ADR-292).
    id: 'doctor.measure',
    titleKey: 'cmd.doctor.measure',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The open check's fix for the chosen findings, after its preview.
    id: 'doctor.fix',
    titleKey: 'cmd.doctor.fix',
    args: none,
    target: 'ui',
    when: 'doctor',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Sets the chosen findings of the open check aside (ADR-296).
    id: 'doctor.ignore',
    titleKey: 'cmd.doctor.ignore',
    args: none,
    target: 'ui',
    when: 'doctor',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'doctor.unignore',
    titleKey: 'cmd.doctor.unignore',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Songs whose files are gone, out of the library; their playlist items stay as ghosts.
    id: 'doctor.remove',
    titleKey: 'cmd.doctor.remove',
    args: z.object({ trackIds: z.array(z.number().int().positive()).min(1).max(FIX_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Files to the OS trash after a native confirmation; a duplicate's playlist items move to the
    // copy kept.
    id: 'doctor.trash',
    titleKey: 'cmd.doctor.trash',
    args: z.object({ items: z.array(TrashItemSchema).min(1).max(FIX_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Writes a seek header into MP3s without one, by a stream-copy remux (ADR-293).
    id: 'doctor.remux',
    titleKey: 'cmd.doctor.remux',
    args: z.object({ trackIds: z.array(z.number().int().positive()).min(1).max(FIX_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'doctor.setIgnored',
    titleKey: 'cmd.doctor.ignore',
    args: z.object({
      check: CheckIdSchema,
      keys: z.array(z.string().min(1).max(300)).min(1).max(FINDINGS_LISTED),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The tap-to-sync editor for the playing song's lyrics (phase-4 §4.7).
    id: 'lyrics.edit',
    titleKey: 'cmd.lyrics.edit',
    args: z.object({}),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The editor's Save: the song's lyrics as tapped. They show from then on, and go into an .lrc
    // beside the song where `lyrics.writeLrc` allows (ADR-284).
    id: 'lyrics.save',
    titleKey: 'cmd.lyrics.save',
    args: z.object({ trackId: z.number().int().positive(), lyrics: LyricsSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // keybindings.md: Ctrl+Z. Reverts the newest entry of the undo log (data-model.md §Undo).
    // A notice's Undo button names its entry, which is reverted only while it is the newest.
    id: 'edit.undo',
    titleKey: 'cmd.edit.undo',
    args: z.object({ entry: z.number().int().positive().optional() }),
    target: 'main',
    when: '!textInput',
    needsVisibleUi: false,
  }),
] as const;

const toolArgs = z.object({ tool: ToolInstallSchema });
const binaryArgs = z.object({ binary: ToolBinarySchema });

/** The tool manager (phase-2 §2.1). Only `tools.install` asks for consent, in a native dialog. */
const tools = [
  defineCommand({
    id: 'tools.install',
    titleKey: 'cmd.tools.install',
    args: toolArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.update',
    titleKey: 'cmd.tools.update',
    args: toolArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.reinstall',
    titleKey: 'cmd.tools.reinstall',
    args: toolArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.rollback',
    titleKey: 'cmd.tools.rollback',
    args: toolArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.verify',
    titleKey: 'cmd.tools.verify',
    args: toolArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.checkUpdates',
    titleKey: 'cmd.tools.checkUpdates',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens main's file dialog; the renderer never sends a path (ADR-032).
    id: 'tools.choosePath',
    titleKey: 'cmd.tools.choosePath',
    args: binaryArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'tools.clearPath',
    titleKey: 'cmd.tools.clearPath',
    args: binaryArgs,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

/**
 * The focused list's selection and rows (ADR-324): the keymap's list keys (Q, Delete, Alt+↑/↓, F2,
 * Vim) and the palette's selection entries. The UI runs them on the list that has focus.
 */
const list = (
  [
    ['list.next', 'listFocus'],
    ['list.previous', 'listFocus'],
    ['list.first', 'listFocus'],
    ['list.last', 'listFocus'],
    ['list.addToQueue', 'listFocus && hasSelection'],
    ['list.playNext', 'listFocus && hasSelection'],
    ['list.remove', 'listFocus && hasSelection'],
    ['list.moveUp', 'listFocus'],
    ['list.moveDown', 'listFocus'],
    ['list.rename', 'listFocus'],
    ['list.editTags', 'listFocus && hasSelection'],
    ['list.removeFromLibrary', 'listFocus && hasSelection'],
    ['list.deleteFile', 'listFocus && hasSelection'],
  ] as const
).map(([id, when]) =>
  defineCommand({
    id,
    titleKey: `cmd.${id}`,
    args: none,
    target: 'ui',
    when,
    needsVisibleUi: false,
  }),
);

const presetId = z.number().int().positive();

/** EQ and output (phase-4 §4.3); the Sound view and the palette run them. */
const output = [
  defineCommand({
    // null: the system default.
    id: 'output.select',
    titleKey: 'cmd.output.select',
    args: z.object({ deviceId: z.string().min(1).max(200).nullable() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The current device's preset; null turns the EQ off.
    id: 'eq.select',
    titleKey: 'cmd.eq.select',
    args: z.object({ presetId: presetId.nullable() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // New filters for the current preset; a built-in one, or another kind, becomes a new preset
    // of the user's (ADR-241).
    id: 'eq.edit',
    titleKey: 'cmd.eq.edit',
    args: EqEditSchema,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // An AutoEQ file the UI read and parsed (ADR-242): a parametric preset, selected.
    id: 'eq.import',
    titleKey: 'cmd.eq.import',
    args: z.object({
      name: z.string().min(1).max(PRESET_NAME_MAX),
      filters: FiltersSchema.min(1),
      preampDb: z.number().min(-60).max(0),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens the Sound view's file picker for a ParametricEQ.txt.
    id: 'eq.chooseFile',
    titleKey: 'cmd.eq.chooseFile',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // A preset of the user's; devices using it turn their EQ off.
    id: 'eq.delete',
    titleKey: 'cmd.eq.delete',
    args: z.object({ presetId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

const rowId = z.number().int().positive();
/** A session's songs, or with null every session's. */
const sessionArg = z.string().min(1).max(100).nullable();

/**
 * The review queue (phase-3 §3.3, ADR-170). Its keys act on the song on screen and the candidate
 * picked (1–5, S, N, Enter, P), so they are UI commands, offered while the queue is open; each
 * sends the `matches.*` command below with the IDs.
 */
const review = [
  ...(
    [
      'review.next',
      'review.accept',
      'review.skip',
      'review.preview',
      'review.searchAgain',
      'review.acceptAbove',
      'review.skipNotFound',
    ] as const
  ).map((id) =>
    defineCommand({
      id,
      titleKey: `cmd.${id}`,
      args: none,
      target: 'ui',
      when: 'review',
      needsVisibleUi: false,
    }),
  ),
  defineCommand({
    id: 'review.pick',
    titleKey: 'cmd.review.pick',
    args: z.object({
      n: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
    }),
    target: 'ui',
    when: 'review',
    needsVisibleUi: false,
  }),
  defineCommand({
    // This candidate for this song: it downloads with the session's matched songs (ADR-164),
    // or is owned at once when its video is in the library. Updates channel trust (ADR-173).
    id: 'matches.accept',
    titleKey: 'cmd.matches.accept',
    args: z.object({ item: rowId, candidate: rowId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The song stays a ghost row and leaves the queue.
    id: 'matches.skip',
    titleKey: 'cmd.matches.skip',
    args: z.object({ item: rowId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Every waiting song whose best candidate scores at least `min` takes it (ADR-175).
    id: 'matches.acceptAbove',
    titleKey: 'cmd.matches.acceptAbove',
    args: z.object({ min: z.number().min(ACCEPT_MIN).max(1), session: sessionArg }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'matches.skipNotFound',
    titleKey: 'cmd.matches.skipNotFound',
    args: z.object({ session: sessionArg }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // "Search again": the user's own words, one search under the budget, scored against the
    // song; its candidates replace the old ones (ADR-176).
    id: 'matches.search',
    titleKey: 'cmd.matches.search',
    args: z.object({ item: rowId, query: z.string().trim().min(1).max(QUERY_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A candidate's 15-second clip on the preview deck (ADR-143); `find.stopPreview` stops it.
    id: 'matches.preview',
    titleKey: 'cmd.matches.preview',
    args: z.object({ candidate: rowId }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

/** The theme editor and packs (phase-6 §6.2, ADR-392). */
const theme = [
  defineCommand({
    // Opens the editor on the theme showing.
    id: 'theme.edit',
    titleKey: 'cmd.theme.edit',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'theme.undo',
    titleKey: 'cmd.theme.undo',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'theme.redo',
    titleKey: 'cmd.theme.redo',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The editor's draft, checked again here: a new user theme (id null) or one of the user's
    // themes overwritten. The saved theme is then shown.
    id: 'theme.save',
    titleKey: 'cmd.theme.save',
    args: z.object({ id: ThemeIdSchema.nullable(), file: ThemeFileSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A `.nusictheme` from main's open dialog, checked (security.md §7), added and shown.
    id: 'theme.import',
    titleKey: 'cmd.theme.import',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // To a `.nusictheme` through main's save dialog; the theme showing when `id` is left out.
    id: 'theme.export',
    titleKey: 'cmd.theme.export',
    args: z.object({ id: ThemeIdSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A user theme, after a native confirmation; the theme showing when `id` is left out.
    id: 'theme.delete',
    titleKey: 'cmd.theme.delete',
    args: z.object({ id: ThemeIdSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The desktop palette dialog: the synced file, and which of its colors go where (6.3).
    id: 'theme.desktopPalette',
    titleKey: 'cmd.theme.desktopPalette',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // A palette file from main's open dialog, watched and applied as a theme layer (6.3).
    id: 'theme.chooseDesktopPalette',
    titleKey: 'cmd.theme.chooseDesktopPalette',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'theme.stopDesktopPalette',
    titleKey: 'cmd.theme.stopDesktopPalette',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A stylesheet from main's open dialog, watched and adopted over the theme (6.4). Main keeps
    // the path and sends windows the checked text.
    id: 'theme.chooseCustomCss',
    titleKey: 'cmd.theme.chooseCustomCss',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'theme.stopCustomCss',
    titleKey: 'cmd.theme.stopCustomCss',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

/** Profiles (phase-6 §6.6, ADR-431). Files come from and go to main's own dialogs. */
const profiles = [
  defineCommand({
    id: 'profile.switch',
    titleKey: 'cmd.profile.switch',
    args: z.object({ name: ProfileNameSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Asks for a name, then `profile.create`.
    id: 'profile.new',
    titleKey: 'cmd.profile.new',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The profile in use, saved under a new name, which is then in use.
    id: 'profile.create',
    titleKey: 'cmd.profile.create',
    args: z.object({ name: ProfileNameSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // After a native confirmation, to the OS trash; the profile in use when `name` is left out.
    id: 'profile.delete',
    titleKey: 'cmd.profile.delete',
    args: z.object({ name: ProfileNameSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A `.nusicprofile` from main's open dialog: only its profile settings, as a new profile.
    id: 'profile.import',
    titleKey: 'cmd.profile.import',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // To a `.nusicprofile` through main's save dialog; the profile in use when `name` is left out.
    id: 'profile.export',
    titleKey: 'cmd.profile.export',
    args: z.object({ name: ProfileNameSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
] as const;

/** Folders and portability (phase-5 §5.4). Folders and files come from main's own dialogs. */
const watchId = z.string().regex(/^[0-9a-f]{8}$/);
const offerIds = z
  .array(z.string().regex(/^[0-9a-f]{12}$/))
  .min(1)
  .max(1000);
const inMain = { target: 'main', when: 'always', needsVisibleUi: false } as const;
/** The LAN remote and party mode (phase-5 §5.5, security.md §6, ADR-350–356). */
const remote = [
  // Asks natively first; binds the network chosen on the Remote page.
  defineCommand({ id: 'remote.enable', titleKey: 'cmd.remote.enable', args: none, ...inMain }),
  defineCommand({ id: 'remote.disable', titleKey: 'cmd.remote.disable', args: none, ...inMain }),
  defineCommand({
    // Asks natively, then shows the pairing link once as a QR code; turns the remote on first.
    id: 'remote.pair',
    titleKey: 'cmd.remote.pair',
    args: z.object({ role: RemoteRoleSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'remote.revoke',
    titleKey: 'cmd.remote.revoke',
    args: z.object({ id: RemoteIdSchema }),
    ...inMain,
  }),
  defineCommand({
    // A guest asks for a song, or votes for one already asked for. `guest` is set by the remote's
    // server from the token it checked, never by what the guest sent (ADR-353).
    id: 'party.request',
    titleKey: 'cmd.party.request',
    args: z.object({ trackId: z.number().int().positive(), guest: RemoteIdSchema.optional() }),
    ...inMain,
  }),
  defineCommand({
    id: 'party.approve',
    titleKey: 'cmd.party.approve',
    args: z.object({ id: z.number().int().positive() }),
    ...inMain,
  }),
  defineCommand({
    id: 'party.decline',
    titleKey: 'cmd.party.decline',
    args: z.object({ id: z.number().int().positive() }),
    ...inMain,
  }),
] as const;
const portability = [
  defineCommand({ id: 'watch.addFolder', titleKey: 'cmd.watch.addFolder', args: none, ...inMain }),
  defineCommand({
    id: 'watch.removeFolder',
    titleKey: 'cmd.watch.removeFolder',
    args: z.object({ id: watchId }),
    ...inMain,
  }),
  defineCommand({
    // The folder's rule: offer new songs, or import them at once (ADR-340).
    id: 'watch.setAuto',
    titleKey: 'cmd.watch.setAuto',
    args: z.object({ id: watchId, auto: z.boolean() }),
    ...inMain,
  }),
  defineCommand({
    // These offers, or every one waiting.
    id: 'watch.import',
    titleKey: 'cmd.watch.import',
    args: z.object({ ids: offerIds.optional() }),
    ...inMain,
  }),
  defineCommand({
    id: 'watch.dismiss',
    titleKey: 'cmd.watch.dismiss',
    args: z.object({ ids: offerIds.optional() }),
    ...inMain,
  }),
  // The portable library (ADR-342): each asks natively, then restarts into the library chosen.
  defineCommand({
    id: 'library.createPortable',
    titleKey: 'cmd.library.createPortable',
    args: none,
    ...inMain,
  }),
  defineCommand({
    id: 'library.openPortable',
    titleKey: 'cmd.library.openPortable',
    args: none,
    ...inMain,
  }),
  defineCommand({
    id: 'library.useLocal',
    titleKey: 'cmd.library.useLocal',
    args: none,
    ...inMain,
  }),
  // Device sync (ADR-346): the chosen playlists to the chosen folder, in the chosen format.
  defineCommand({
    id: 'sync.chooseFolder',
    titleKey: 'cmd.sync.chooseFolder',
    args: none,
    ...inMain,
  }),
  defineCommand({ id: 'sync.run', titleKey: 'cmd.sync.run', args: none, ...inMain }),
  defineCommand({ id: 'sync.cancel', titleKey: 'cmd.sync.cancel', args: none, ...inMain }),
  // The library manifest (ADR-348): export, then read one back, preview it and rebuild.
  defineCommand({ id: 'manifest.export', titleKey: 'cmd.manifest.export', args: none, ...inMain }),
  defineCommand({ id: 'manifest.open', titleKey: 'cmd.manifest.open', args: none, ...inMain }),
  defineCommand({
    id: 'manifest.rebuild',
    titleKey: 'cmd.manifest.rebuild',
    args: z.object({ token: z.string().regex(/^[0-9a-f]{32}$/) }),
    ...inMain,
  }),
  defineCommand({
    id: 'manifest.discard',
    titleKey: 'cmd.manifest.discard',
    args: none,
    ...inMain,
  }),
] as const;

/**
 * Backups, updates and privacy (phase-5 §5.7). Files come from main's own dialogs; a full restore
 * and allowing local sources ask natively first (ADR-370–377).
 */
const backups = [
  defineCommand({
    id: 'backup.exportSettings',
    titleKey: 'cmd.backup.exportSettings',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // A settings file: profile and library settings only, never app settings. A profile travels
    // as a `.nusicprofile` (profile.export / profile.import, 6.6).
    id: 'backup.importSettings',
    titleKey: 'cmd.backup.importSettings',
    args: none,
    ...inMain,
  }),
  defineCommand({
    id: 'backup.exportArchive',
    titleKey: 'cmd.backup.exportArchive',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // Checks the archive, asks natively, then restarts into it.
    id: 'backup.restoreArchive',
    titleKey: 'cmd.backup.restoreArchive',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // Every playlist as its own file, in a folder from main's dialog.
    id: 'playlist.exportAll',
    titleKey: 'cmd.playlist.exportAll',
    args: z.object({ format: z.enum(PLAYLIST_FORMATS) }),
    ...inMain,
  }),
  defineCommand({
    id: 'diagnostics.copyReport',
    titleKey: 'cmd.diagnostics.copyReport',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // Saved sign-ins that can't be read are renamed, never deleted, so new ones can be saved
    // (ADR-582). Asks natively first.
    id: 'secrets.setAside',
    titleKey: 'cmd.secrets.setAside',
    args: none,
    ...inMain,
  }),
  defineCommand({
    id: 'app.checkForUpdates',
    titleKey: 'cmd.app.checkForUpdates',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // Restart to update: installs the downloaded update and quits; the only way one installs
    // unless the user turned on installing at quit (ADR-523).
    id: 'app.installUpdate',
    titleKey: 'cmd.app.installUpdate',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // The newest release's page on GitHub, when a check found one.
    id: 'app.openReleasePage',
    titleKey: 'cmd.app.openReleasePage',
    args: none,
    ...inMain,
  }),
  defineCommand({
    // Turning it on asks natively (security.md §7, threat 9; ADR-327).
    id: 'network.setLocalSources',
    titleKey: 'cmd.network.setLocalSources',
    args: z.object({ on: z.union([z.literal(true), z.literal(false)]) }),
    ...inMain,
  }),
] as const;

export const commandList = [
  ...player,
  ...portability,
  ...backups,
  ...remote,
  ...playlists,
  ...tools,
  ...list,
  ...review,
  ...output,
  defineCommand({
    id: 'palette.open',
    titleKey: 'cmd.palette.open',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Screens the URL, then queues it, or the playlist entries chosen from its preview, with the
    // import's options; any left out are the settings' (phase-2 §2.2, §2.5). Pressing Download
    // in the import sheet is the confirmation security.md §4 asks for.
    id: 'downloads.start',
    titleKey: 'cmd.downloads.start',
    args: z.object({
      url: z.string().min(1).max(URL_MAX),
      entries: z.array(z.string().min(1).max(URL_MAX)).min(1).max(MAX_ENTRIES).optional(),
      options: ChosenOptionsSchema.optional(),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Screens and resolves a link into a preview card (phase-2 §2.5); the result arrives as an
    // `import.previewed` event. A link from outside (deep link, command line) or `dropped` on
    // the window is confirmed in a native dialog first (security.md §4, §7; ADR-131).
    id: 'import.lookUp',
    titleKey: 'cmd.import.lookUp',
    args: z.object({ url: z.string().min(1).max(URL_MAX), dropped: z.boolean().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Playlist files (phase-3 §3.1): main's open dialog, then the parser utility reads the file
    // into a draft (an `import.draft` event). Nothing is saved until `import.start`. `path` skips
    // the dialog, and only `nusic --import <file>` may give one (phase-5 §5.3, ADR-333).
    id: 'import.chooseFile',
    titleKey: 'cmd.import.chooseFile',
    args: z.object({ path: z.string().min(1).max(LOCATION_MAX).optional() }),
    target: 'main',
    when: 'always',
    // Its picker and the draft it opens are in the window.
    needsVisibleUi: true,
  }),
  defineCommand({
    // A pasted list: "Artist - Title" lines, or a CSV, M3U or JSON playlist's text.
    id: 'import.pasteList',
    titleKey: 'cmd.import.pasteList',
    args: z.object({ text: z.string().trim().min(1).max(PASTE_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The draft becomes sessions and playlists: every playlist in it, or the `lists` chosen; a
    // CSV through the columns `mapping` names. `name` renames a single playlist. `search`: the
    // songs the library lacks are looked for on YouTube (3.2).
    id: 'import.start',
    titleKey: 'cmd.import.start',
    args: z.object({
      token: z.string().regex(/^[0-9a-f]{32}$/u),
      lists: z.array(z.number().int().nonnegative()).max(LISTS_MAX).optional(),
      mapping: CsvMappingSchema.optional(),
      name: PlaylistNameSchema.optional(),
      search: z.boolean().optional(),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // An import's songs found with confidence join the downloads queue (matching.md §5).
    id: 'import.download',
    titleKey: 'cmd.import.download',
    args: z.object({ id: z.string().min(1).max(100) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A YouTube channel's or SoundCloud artist's uploads from now on, in a new linked playlist
    // (phase-3 §3.6, ADR-214). Opt-in: only this command follows anything.
    id: 'import.follow',
    titleKey: 'cmd.import.follow',
    args: z.object({ url: z.string().max(URL_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'import.discard',
    titleKey: 'cmd.import.discard',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Find music (phase-2 §2.6): YouTube's candidates for a song, artist or album, sent as a
    // `find.results` event. Spends two requests of YouTube's budget, so it runs only when asked:
    // a press of Search, never a keystroke (ADR-140).
    id: 'find.search',
    titleKey: 'cmd.find.search',
    args: z.object({ query: z.string().trim().min(1).max(QUERY_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A 15-second clip of a video the last searches offered, on the preview deck (ADR-143).
    id: 'find.preview',
    titleKey: 'cmd.find.preview',
    args: z.object({ id: z.string().regex(VIDEO_ID) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'find.stopPreview',
    titleKey: 'cmd.find.stopPreview',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens Find music with the field focused; a query fills it in, and nothing is searched.
    id: 'find.open',
    titleKey: 'cmd.find.open',
    args: z.object({ query: z.string().max(QUERY_MAX).optional() }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // A queued or running job, or one waiting for an answer (phase-2 §2.3).
    id: 'downloads.cancel',
    titleKey: 'cmd.downloads.cancel',
    args: jobId,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A failed or canceled job again; for one that asked (a duplicate, a long item), "Download
    // anyway".
    id: 'downloads.retry',
    titleKey: 'cmd.downloads.retry',
    args: jobId,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'downloads.retryFailed',
    titleKey: 'cmd.downloads.retryFailed',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Global pause: nothing starts, and downloads still contacting a site go back to the queue.
    id: 'downloads.pause',
    titleKey: 'cmd.downloads.pause',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'downloads.resume',
    titleKey: 'cmd.downloads.resume',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Reprioritize: a queued job moves before another, or to the end when `before` is null.
    id: 'downloads.move',
    titleKey: 'cmd.downloads.move',
    args: z.object({
      id: z.string().min(1).max(100),
      before: z.string().min(1).max(100).nullable(),
    }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A failed download's, or a failed look-up's (by its link), redacted debug report: main puts
    // it on the clipboard and sends it nowhere (phase-2 §2.7, ADR-148).
    id: 'downloads.copyReport',
    titleKey: 'cmd.downloads.copyReport',
    args: z.union([jobId, z.object({ link: z.string().min(1).max(URL_MAX) })]),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'window.show',
    titleKey: 'cmd.window.show',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'window.minimize',
    titleKey: 'cmd.window.minimize',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'window.toggleMaximize',
    titleKey: 'cmd.window.toggleMaximize',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'window.close',
    titleKey: 'cmd.window.close',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens the mini player, or closes it (phase-5 §5.1).
    id: 'mini.toggle',
    titleKey: 'cmd.mini.toggle',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'mini.setLayout',
    titleKey: 'cmd.mini.setLayout',
    args: z.object({ layout: z.enum(MINI_LAYOUTS) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'app.quit',
    titleKey: 'cmd.app.quit',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Restarts without `--safe-mode` (phase-6 §6.4); does nothing outside safe mode.
    id: 'app.leaveSafeMode',
    titleKey: 'cmd.app.leaveSafeMode',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'import.openSheet',
    titleKey: 'cmd.import.openSheet',
    // Displayed only; never resolved or fetched until the user confirms (security.md §4).
    args: z.object({ url: z.string().max(URL_MAX).optional() }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'nav.go',
    titleKey: 'cmd.nav.go',
    args: nav,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'library.addFolder',
    titleKey: 'cmd.library.addFolder',
    // `watched` asks for a folder; `managed` creates and adds ~/Music/Nusic (ADR-031).
    args: z.object({ mode: z.enum(['watched', 'managed']) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // `nusic --play <query>` (phase-5 §5.3): the songs a library search finds, in its order.
    id: 'library.play',
    titleKey: 'cmd.library.play',
    args: z.object({ query: z.string().trim().min(1).max(QUERY_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'library.removeFolder',
    titleKey: 'cmd.library.removeFolder',
    args: z.object({ rootId: z.number().int().positive() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'library.rescan',
    titleKey: 'cmd.library.rescan',
    args: z.object({ rootId: z.number().int().positive().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Songs removed from the library come back with the next scan, of one folder or all (ADR-200).
    id: 'library.addBackRemoved',
    titleKey: 'cmd.library.addBackRemoved',
    args: z.object({ rootId: z.number().int().positive().optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens the Scrobbling page at the service's sign-in (phase-4 §4.9); credentials are typed
    // there and go to main as `scrobble.signIn`, never through a command.
    id: 'scrobble.connect',
    titleKey: 'cmd.scrobble.connect',
    args: z.object({ service: ScrobbleServiceSchema }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Forgets the service's credentials and drops the scrobbles waiting for it.
    id: 'scrobble.disconnect',
    titleKey: 'cmd.scrobble.disconnect',
    args: z.object({ service: ScrobbleServiceSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Stops waiting for Last.fm's browser sign-in, keeping whatever was connected before.
    id: 'scrobble.cancelSignIn',
    titleKey: 'cmd.scrobble.cancelSignIn',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens Import playlists at the Spotify card (phase-3 §3.4): the Client ID field, or the
    // playlist picker once connected. The Client ID goes to main as `spotify.signIn`, never as a
    // command arg (ADR-181).
    id: 'spotify.connect',
    titleKey: 'cmd.spotify.connect',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Stops waiting for Spotify's sign-in in the browser; its listener closes.
    id: 'spotify.cancelSignIn',
    titleKey: 'cmd.spotify.cancelSignIn',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Copies the waiting sign-in's link, for a session where no browser opened (ADR-189). Main
    // writes the clipboard; the link never reaches a window.
    id: 'spotify.copySignInLink',
    titleKey: 'cmd.spotify.copySignInLink',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Forgets the Client ID and the tokens.
    id: 'spotify.disconnect',
    titleKey: 'cmd.spotify.disconnect',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Reads the playlists chosen in the picker, and Liked Songs, into an import draft.
    id: 'spotify.read',
    titleKey: 'cmd.spotify.read',
    args: SpotifyReadSchema,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens Import playlists at another source's card (phase-3 §3.5): YouTube Music, Apple
    // Music, Deezer, Last.fm or ListenBrainz.
    id: 'import.fromSource',
    titleKey: 'cmd.import.fromSource',
    args: z.object({ source: ImportSourceSchema }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Reads a public Deezer playlist, by its link, into an import draft (ADR-191).
    id: 'import.deezer',
    titleKey: 'cmd.import.deezer',
    args: z.object({ link: z.string().trim().min(1).max(URL_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Reads the loved tracks of the Last.fm account connected for scrobbling (ADR-192).
    id: 'import.lastfmLoved',
    titleKey: 'cmd.import.lastfmLoved',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Reads the ListenBrainz playlists chosen in the picker (ADR-193).
    id: 'import.listenbrainz',
    titleKey: 'cmd.import.listenbrainz',
    args: z.object({ ids: z.array(z.string().regex(MBID)).min(1).max(LISTS_MAX) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Listening history (phase-3 §3.7): main's picker for Spotify's streaming history or the
    // ListenBrainz export, files or the folder holding them; the parser utility reads each.
    id: 'history.chooseFiles',
    titleKey: 'cmd.history.chooseFiles',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Reads the scrobbles of the Last.fm account connected on the Scrobbling page (ADR-454).
    id: 'history.lastfm',
    titleKey: 'cmd.history.lastfm',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Stops the history import under way; nothing of it is saved.
    id: 'history.cancel',
    titleKey: 'cmd.history.cancel',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Removes an imported history's plays, after a native confirmation (ADR-455).
    id: 'history.remove',
    titleKey: 'cmd.history.remove',
    args: z.object({ id: z.number().int().positive() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Saves the year's Rewind cards (phase-7 §7.6, ADR-515) as PNGs in a folder main's dialog
    // picks; the tasks window draws them. No year: the newest with plays.
    id: 'rewind.export',
    titleKey: 'cmd.rewind.export',
    args: z.object({ year: YearSchema.optional() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // First-run onboarding again, from its first step (phase-7 §7.6, ADR-511).
    id: 'onboarding.open',
    titleKey: 'cmd.onboarding.open',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The one-time download notice (ADR-104), shown now: onboarding's legal step asks it here
    // instead of at the first download. Already accepted, it asks nothing (ADR-513).
    id: 'downloads.notice',
    titleKey: 'cmd.downloads.notice',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Opens the Stats page at its imported listening history.
    id: 'history.show',
    titleKey: 'cmd.history.show',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The now-playing file's folder, from main's folder dialog; choosing one turns the file on
    // (phase-5 §5.6, ADR-364). The path never leaves main.
    id: 'integrations.chooseNowPlayingFolder',
    titleKey: 'cmd.integrations.chooseNowPlayingFolder',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'nav.search',
    titleKey: 'cmd.nav.search',
    // Opens Search with the field focused; a query fills it in.
    args: z.object({ query: z.string().max(500).optional() }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'view.toggleQueue',
    titleKey: 'cmd.view.toggleQueue',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The right panel's lyrics (phase-4 §4.7); it takes the panel's place of Up Next.
    id: 'view.toggleLyrics',
    titleKey: 'cmd.view.toggleLyrics',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // The full-window now-playing view (phase-7 §7.1, ADR-440).
    id: 'view.toggleStage',
    titleKey: 'cmd.view.toggleStage',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Escape's way out of Stage; the palette offers it only there.
    id: 'view.closeStage',
    titleKey: 'cmd.view.closeStage',
    args: none,
    target: 'ui',
    when: 'stage',
    needsVisibleUi: true,
  }),
  defineCommand({
    // Stage view's visualizer (phase-7 §7.2): the next in `visualizer.stage`, then none.
    id: 'view.nextVisualizer',
    titleKey: 'cmd.view.nextVisualizer',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // The Milkdrop visualizer's next and previous preset (ADR-479), wrapping around. The palette
    // offers them only once a preset ships (ADR-556); until then they do nothing.
    id: 'view.nextPreset',
    titleKey: 'cmd.view.nextPreset',
    args: none,
    target: 'main',
    when: presetsWhen,
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'view.previousPreset',
    titleKey: 'cmd.view.previousPreset',
    args: none,
    target: 'main',
    when: presetsWhen,
    needsVisibleUi: false,
  }),
  defineCommand({
    // The now-playing bar's right-hand time: the track's length or the time left (ADR-074).
    id: 'view.toggleRemainingTime',
    titleKey: 'cmd.view.toggleRemainingTime',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Sets `appearance.theme`; the UI restyles without reloading (phase-6 §6.1). Main refuses an
    // ID that names no built-in or user theme.
    id: 'view.setTheme',
    titleKey: 'cmd.view.setTheme',
    args: z.object({ id: ThemeIdSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // How much the playing album's art colors the theme showing: not at all, the accent, or the
    // accent and surfaces (phase-6 §6.3). Kept per theme in `appearance.artColor`.
    id: 'view.setArtColor',
    titleKey: 'cmd.view.setArtColor',
    args: z.object({ strength: z.enum(ART_STRENGTHS) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  // Layout (phase-6 §6.5): each sets a layout setting; the panel's place is the UI's (ADR-421).
  defineCommand({
    id: 'view.toggleSidebar',
    titleKey: 'cmd.view.toggleSidebar',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'view.toggleSidebarItem',
    titleKey: 'cmd.view.toggleSidebarItem',
    args: z.object({ item: NavItemSchema }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // One place up (-1) or down (1) among the links shown.
    id: 'view.moveSidebarItem',
    titleKey: 'cmd.view.moveSidebarItem',
    args: z.object({ item: NavItemSchema, by: z.number().int().min(-1).max(1) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.pin',
    titleKey: 'cmd.playlist.pin',
    args: z.object({ id: z.number().int().positive() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playlist.unpin',
    titleKey: 'cmd.playlist.unpin',
    args: z.object({ id: z.number().int().positive() }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Right of the content, under it, or floating over it; remembered for the view (ADR-421).
    id: 'view.setPanelPosition',
    titleKey: 'cmd.view.setPanelPosition',
    args: z.object({ position: z.enum(PANEL_POSITIONS) }),
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
  defineCommand({
    id: 'view.setBarPreset',
    titleKey: 'cmd.view.setBarPreset',
    args: z.object({ preset: z.enum(BAR_PRESETS) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'view.setBarPosition',
    titleKey: 'cmd.view.setBarPosition',
    args: z.object({ position: z.enum(BAR_POSITIONS) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Now-playing skins (phase-7 §7.4): one palette entry each.
    id: 'view.setSkin',
    titleKey: 'cmd.view.setSkin',
    args: z.object({ skin: z.enum(SKINS) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // A Winamp `.wsz` from main's open dialog, checked and copied into userData (ADR-496), then
    // shown as the classic skin.
    id: 'skin.import',
    titleKey: 'cmd.skin.import',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'view.setDensity',
    titleKey: 'cmd.view.setDensity',
    args: z.object({ density: z.enum(DENSITIES) }),
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    // Shows a title bar or backdrop change, which takes a new window (ADR-425).
    id: 'app.restart',
    titleKey: 'cmd.app.restart',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  ...theme,
  ...profiles,
] as const;

export type Command = (typeof commandList)[number];
export type CommandId = Command['id'];
export type CommandArgs<Id extends CommandId> = z.output<Extract<Command, { id: Id }>['args']>;

export const commandById: ReadonlyMap<string, Command> = new Map(commandList.map((c) => [c.id, c]));

// Which origins may dispatch what (architecture.md §5).
// OS media controls expose no shuffle, repeat or volume (ADR-007).
/** Exactly what MediaSession actions map to (ADR-007); `playback.playTrack` is not one. */
const transport = [
  'playback.play',
  'playback.pause',
  'playback.toggle',
  'playback.stop',
  'queue.next',
  'queue.previous',
  'player.seek',
];
const originPatterns: Record<CommandOrigin, readonly string[]> = {
  palette: ['*'],
  keybinding: ['*'],
  menu: ['*'],
  tray: ['*'],
  // The mini player's own buttons (ADR-314); main assigns this origin to anything it sends.
  mini: ['playback.*', 'queue.next', 'queue.previous', 'player.*', 'window.show', 'mini.*'],
  mpris: transport,
  smtc: transport,
  cli: [
    'playback.*',
    'queue.*',
    'library.play',
    'import.openSheet',
    'import.chooseFile',
    'window.show',
  ],
  deeplink: ['import.openSheet'],
  // A link found on the clipboard as the window gains focus (phase-5 §5.3, ADR-336).
  clipboard: ['import.openSheet'],
  // A paired phone (phase-5 §5.5). Its reads (now playing, Up Next, search, covers) are the
  // server's own endpoints, not commands (ADR-351).
  remote: ['playback.*', 'queue.add', 'queue.next', 'queue.previous'],
  // A party guest: requests only (security.md §6).
  guest: ['party.request'],
};

export function originAllows(origin: CommandOrigin, id: string): boolean {
  return originPatterns[origin].some(
    (p) => p === '*' || p === id || (p.endsWith('.*') && id.startsWith(p.slice(0, -1))),
  );
}
