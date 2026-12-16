// Command registry metadata (architecture.md §5). Handlers live in the owning process.
import { z } from 'zod';

export type CommandTarget = 'main' | 'engine' | 'ui';
export type CommandOrigin =
  | 'palette'
  | 'keybinding'
  | 'menu'
  | 'tray'
  | 'mpris'
  | 'smtc'
  | 'cli'
  | 'deeplink'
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
const nav = z.object({
  view: z
    .string()
    .regex(/^[a-z][a-z0-9-]*(\/[A-Za-z0-9_-]+)*$/)
    .max(200),
});

export const commandList = [
  defineCommand({
    id: 'playback.toggle',
    titleKey: 'cmd.playback.toggle',
    args: none,
    target: 'engine',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'playback.playTrack',
    titleKey: 'cmd.playback.playTrack',
    args: z.object({ trackId: z.number().int().positive() }),
    target: 'engine',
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
    id: 'app.quit',
    titleKey: 'cmd.app.quit',
    args: none,
    target: 'main',
    when: 'always',
    needsVisibleUi: false,
  }),
  defineCommand({
    id: 'import.openSheet',
    titleKey: 'cmd.import.openSheet',
    // Displayed only; never resolved or fetched until the user confirms (security.md §4).
    args: z.object({ url: z.string().max(4096).optional() }),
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
    id: 'view.toggleQueue',
    titleKey: 'cmd.view.toggleQueue',
    args: none,
    target: 'ui',
    when: 'always',
    needsVisibleUi: true,
  }),
] as const;

export type Command = (typeof commandList)[number];
export type CommandId = Command['id'];
export type CommandArgs<Id extends CommandId> = z.output<Extract<Command, { id: Id }>['args']>;

export const commandById: ReadonlyMap<string, Command> = new Map(commandList.map((c) => [c.id, c]));

// Which origins may dispatch what (architecture.md §5).
const transport = [
  'playback.*',
  'queue.next',
  'queue.previous',
  'player.seek',
  'player.volume',
  'player.shuffle',
  'player.repeat',
];
const originPatterns: Record<CommandOrigin, readonly string[]> = {
  palette: ['*'],
  keybinding: ['*'],
  menu: ['*'],
  tray: ['*'],
  mpris: transport,
  smtc: transport,
  cli: ['playback.*', 'queue.*', 'library.play', 'import.openSheet', 'window.show'],
  deeplink: ['import.openSheet'],
  remote: ['playback.*', 'queue.add', 'queue.next', 'queue.previous', 'library.search'],
  guest: ['party.request'],
};

export function originAllows(origin: CommandOrigin, id: string): boolean {
  return originPatterns[origin].some(
    (p) => p === '*' || p === id || (p.endsWith('.*') && id.startsWith(p.slice(0, -1))),
  );
}
