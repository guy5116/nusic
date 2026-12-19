// Keybindings (keybindings.md): key notation, `when` expressions, the default keymap, the user's
// overrides and conflict detection. Pure, so main validates the setting with the same code the UI
// runs (ADR-320).
import { z } from 'zod';
import { commandById } from './commands';

export const CONTEXT_KEYS = [
  'textInput',
  'listFocus',
  'hasSelection',
  'stage',
  'vim',
  'modalOpen',
  'review',
  'themeEditor',
  'doctor',
] as const;
export type ContextKey = (typeof CONTEXT_KEYS)[number];
export type KeyContext = Readonly<Record<ContextKey, boolean>>;

/** Chords time out after this long (keybindings.md §4). */
export const CHORD_MS = 800;
/** Strokes in one binding: one key, or a chord of two (`g g`). */
export const MAX_STROKES = 2;

// --- `when` expressions -------------------------------------------------------------------------

type When = (c: KeyContext) => boolean;
const compiled = new Map<string, When | null>();
const isContextKey = (s: string): s is ContextKey =>
  (CONTEXT_KEYS as readonly string[]).includes(s);

/**
 * `&&`, `||`, `!` and parentheses over the context keys; `always` is true. Null when it doesn't
 * parse or names an unknown key.
 */
export function compileWhen(src: string): When | null {
  const hit = compiled.get(src);
  if (hit !== undefined) return hit;
  const tokens = src.match(/&&|\|\||[!()]|[A-Za-z]+|\S/g) ?? [];
  let i = 0;
  const or = (): When | null => {
    const parts: When[] = [];
    for (;;) {
      const p = and();
      if (!p) return null;
      parts.push(p);
      if (tokens[i] !== '||') break;
      i++;
    }
    return parts.length === 1 ? (parts[0] ?? null) : (c) => parts.some((p) => p(c));
  };
  const and = (): When | null => {
    const parts: When[] = [];
    for (;;) {
      const p = unary();
      if (!p) return null;
      parts.push(p);
      if (tokens[i] !== '&&') break;
      i++;
    }
    return parts.length === 1 ? (parts[0] ?? null) : (c) => parts.every((p) => p(c));
  };
  const unary = (): When | null => {
    const tok = tokens[i++];
    if (tok === '!') {
      const p = unary();
      return p && ((c) => !p(c));
    }
    if (tok === '(') {
      const p = or();
      return tokens[i++] === ')' ? p : null;
    }
    if (tok === 'always') return () => true;
    if (tok !== undefined && isContextKey(tok)) return (c) => c[tok];
    return null;
  };
  const fn = tokens.length > 0 ? or() : null;
  const result = fn && i === tokens.length ? fn : null;
  compiled.set(src, result);
  return result;
}

export const whenHolds = (when: string, c: KeyContext): boolean => compileWhen(when)?.(c) ?? false;

/** Every context that can happen: a selection exists only in a focused list. */
const ALL_CONTEXTS: KeyContext[] = Array.from(
  { length: 1 << CONTEXT_KEYS.length },
  (_, n) => Object.fromEntries(CONTEXT_KEYS.map((k, i) => [k, (n & (1 << i)) !== 0])) as KeyContext,
).filter((c) => c.listFocus || !c.hasSelection);

/** Both can be true at once (keybindings.md §4, "the same `when` scope"). */
export const whenOverlap = (a: string, b: string): boolean =>
  ALL_CONTEXTS.some((c) => whenHolds(a, c) && whenHolds(b, c));

/** True only while `key` is: a binding meant for a list says so (ADR-322). */
export const whenRequires = (when: string, key: ContextKey): boolean =>
  ALL_CONTEXTS.every((c) => c[key] || !whenHolds(when, c));

// --- Key notation -------------------------------------------------------------------------------

const NAMED = new Set([
  'space',
  'enter',
  'escape',
  'tab',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'contextmenu',
  ...Array.from({ length: 24 }, (_, i) => `f${String(i + 1)}`),
]);
const ALIASES: Record<string, string> = {
  esc: 'escape',
  del: 'delete',
  return: 'enter',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  menu: 'contextmenu',
};
const isLetter = (k: string): boolean => /^\p{L}$/u.test(k) && k.toUpperCase() !== k.toLowerCase();

/**
 * One stroke in canonical form: `ctrl`, `alt` and `shift` in that order, then the key. Shift goes
 * only with letters and named keys; other characters are written as typed (`?`, not `shift+/`),
 * which keeps bindings independent of the keyboard layout. Meta (Cmd) counts as Ctrl.
 */
export function parseStroke(s: string): string | null {
  const m = /^((?:(?:ctrl|control|alt|shift|meta|cmd)\+)*)(.+)$/i.exec(s.trim());
  if (!m) return null;
  const mods = new Set(
    (m[1] ?? '')
      .toLowerCase()
      .split('+')
      .filter(Boolean)
      .map((x) => (x === 'control' || x === 'meta' || x === 'cmd' ? 'ctrl' : x)),
  );
  let key = (m[2] ?? '').toLowerCase();
  key = ALIASES[key] ?? key;
  const single = Array.from(key).length === 1;
  if (!single && !NAMED.has(key)) return null;
  if (mods.has('shift') && single && !isLetter(key)) return null;
  return [...['ctrl', 'alt', 'shift'].filter((x) => mods.has(x)), key].join('+');
}

/** A key sequence: one stroke, or a chord of strokes separated by spaces. */
export function parseKeys(s: string): string | null {
  const strokes = s.trim().split(/\s+/);
  if (strokes.length > MAX_STROKES) return null;
  const out = strokes.map(parseStroke);
  return out.every((x) => x !== null) ? out.join(' ') : null;
}

export interface KeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const IGNORED = new Set([
  'Control',
  'Shift',
  'Alt',
  'AltGraph',
  'Meta',
  'OS',
  'Super',
  'Hyper',
  'Fn',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Dead',
  'Process',
  'Compose',
  'Unidentified',
]);

/** The stroke a key press makes, or null for a lone modifier or a key with no name. */
export function strokeOf(e: KeyInput): string | null {
  if (IGNORED.has(e.key)) return null;
  let key = e.key === ' ' ? 'space' : e.key;
  if (Array.from(key).length === 1) {
    // Letters of another layout fall back to the physical key, so Ctrl+K works in Cyrillic too.
    const physical = /^Key([A-Z])$/.exec(e.code)?.[1];
    if (isLetter(key) && !/^[a-z]$/i.test(key) && physical) key = physical;
    key = key.toLowerCase();
  } else key = key.toLowerCase().replace(/^arrow/, '');
  if (key === 'space' || NAMED.has(key) || Array.from(key).length === 1) {
    const shift = e.shiftKey && (NAMED.has(key) || isLetter(key));
    return [e.ctrlKey || e.metaKey ? 'ctrl' : '', e.altKey ? 'alt' : '', shift ? 'shift' : '', key]
      .filter(Boolean)
      .join('+');
  }
  return key; // a media key or another one no binding can name
}

/** A key that types text when no modifier but Shift is held: typing always wins (ADR-322). */
export const isTyping = (stroke: string): boolean =>
  stroke === 'space' || stroke === 'shift+space' || /^(shift\+)?[^+]$|^(shift\+)?\+$/u.test(stroke);

// --- Bindings -----------------------------------------------------------------------------------

export const KeysSchema = z
  .string()
  .max(64)
  .transform((s, ctx) => {
    const keys = parseKeys(s);
    if (keys !== null) return keys;
    ctx.addIssue({ code: 'custom', message: `"${s}" is not a key or a chord of two keys` });
    return z.NEVER;
  });
export const WhenSchema = z
  .string()
  .max(200)
  .refine((s) => compileWhen(s) !== null, { error: 'not a valid `when` expression' });
const CommandIdSchema = z
  .string()
  .max(100)
  .regex(/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/);

/**
 * One entry of the user's keymap (the `keys.bindings` setting). Entries for a command (with these
 * args) replace its default keys; `key: null` leaves it unbound. Without `when`, the default
 * binding's applies, else the command's (ADR-321).
 */
export const UserBindingSchema = z
  .object({
    command: CommandIdSchema,
    args: z.record(z.string(), z.json()).optional(),
    key: KeysSchema.nullable(),
    when: WhenSchema.optional(),
  })
  .strict();
export type UserBinding = z.output<typeof UserBindingSchema>;
export const UserKeymapSchema = z.array(UserBindingSchema).max(500);

export interface Binding {
  readonly key: string;
  readonly command: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly when: string;
}

const typing = '!textInput && !modalOpen';
const notTyping = '!textInput';
const inList = 'listFocus';
const onSelection = 'listFocus && hasSelection';
const vim = 'vim && listFocus && !textInput';
const inReview = `review && ${typing}`;

/** keybindings.md §2 and §3, for the commands that exist (ADR-323). */
export const DEFAULT_KEYMAP: readonly Binding[] = [
  { key: 'space', command: 'playback.toggle', when: typing },
  { key: 'left', command: 'player.seek', args: { by: -5 }, when: '!textInput && !listFocus' },
  { key: 'right', command: 'player.seek', args: { by: 5 }, when: '!textInput && !listFocus' },
  {
    key: 'shift+left',
    command: 'player.seek',
    args: { by: -30 },
    when: '!textInput && !listFocus',
  },
  {
    key: 'shift+right',
    command: 'player.seek',
    args: { by: 30 },
    when: '!textInput && !listFocus',
  },
  { key: 'ctrl+left', command: 'queue.previous', when: notTyping },
  { key: 'ctrl+right', command: 'queue.next', when: notTyping },
  { key: 'ctrl+down', command: 'player.volume', args: { by: -0.05 }, when: notTyping },
  { key: 'ctrl+up', command: 'player.volume', args: { by: 0.05 }, when: notTyping },
  { key: 'm', command: 'player.toggleMute', when: typing },
  { key: 'ctrl+k', command: 'palette.open', when: 'always' },
  { key: 'ctrl+f', command: 'nav.search', when: 'always' },
  { key: '/', command: 'nav.search', when: notTyping },
  { key: 'ctrl+i', command: 'import.openSheet', when: 'always' },
  { key: 'ctrl+shift+f', command: 'find.open', when: 'always' },
  { key: 'shift+q', command: 'list.playNext', when: onSelection },
  { key: 'q', command: 'list.addToQueue', when: onSelection },
  { key: 'ctrl+l', command: 'track.love', when: 'always' },
  { key: 'ctrl+shift+q', command: 'view.toggleQueue', when: 'always' },
  { key: 'ctrl+shift+l', command: 'view.toggleLyrics', when: 'always' },
  { key: 'f11', command: 'view.toggleStage', when: 'always' },
  { key: 'escape', command: 'view.closeStage', when: 'stage && !modalOpen' },
  { key: 'v', command: 'view.nextVisualizer', when: `stage && ${typing}` },
  { key: ']', command: 'view.nextPreset', when: `stage && ${typing}` },
  { key: '[', command: 'view.previousPreset', when: `stage && ${typing}` },
  // In the review queue S skips (ADR-170).
  { key: 's', command: 'player.shuffle', when: `${typing} && !review` },
  { key: 'r', command: 'player.repeat', when: typing },
  { key: 'ctrl+,', command: 'nav.go', args: { view: 'settings' }, when: 'always' },
  { key: 'ctrl+z', command: 'edit.undo', when: '!textInput && !themeEditor' },
  // In the theme editor the undo keys are its own (ADR-392); text fields keep theirs.
  { key: 'ctrl+z', command: 'theme.undo', when: 'themeEditor && !textInput' },
  { key: 'ctrl+shift+z', command: 'theme.redo', when: 'themeEditor && !textInput' },
  { key: 'delete', command: 'list.remove', when: onSelection },
  { key: 'alt+up', command: 'list.moveUp', when: inList },
  { key: 'alt+down', command: 'list.moveDown', when: inList },
  { key: 'f2', command: 'list.rename', when: inList },
  { key: 'j', command: 'list.next', when: vim },
  { key: 'k', command: 'list.previous', when: vim },
  { key: 'g g', command: 'list.first', when: vim },
  { key: 'shift+g', command: 'list.last', when: vim },
  { key: 'd d', command: 'list.remove', when: `${vim} && hasSelection` },
  // The review queue (phase-3 §3.3): 1–5 pick, S skip, N next, Enter accept, P preview.
  ...([1, 2, 3, 4, 5] as const).map((n) => ({
    key: String(n),
    command: 'review.pick',
    args: { n },
    when: inReview,
  })),
  { key: 's', command: 'review.skip', when: inReview },
  { key: 'n', command: 'review.next', when: inReview },
  { key: 'enter', command: 'review.accept', when: inReview },
  { key: 'p', command: 'review.preview', when: inReview },
];

/** Sorted keys, so `{a, b}` and `{b, a}` are the same args. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/** A command with these args: what a row of the keybindings editor stands for. */
export const actionId = (command: string, args?: Readonly<Record<string, unknown>>): string =>
  args && Object.keys(args).length > 0 ? `${command} ${stable(args)}` : command;

const runnable = (command: string, args: unknown): boolean =>
  commandById.get(command)?.args.safeParse(args ?? {}).success ?? false;

/** A user binding's `when` when it names none: its default binding's, else its command's. */
export function inheritedWhen(
  command: string,
  args?: Readonly<Record<string, unknown>>,
  defaults: readonly Binding[] = DEFAULT_KEYMAP,
): string {
  const id = actionId(command, args);
  return (
    defaults.find((d) => actionId(d.command, d.args) === id)?.when ??
    commandById.get(command)?.when ??
    'always'
  );
}

/** The defaults with the user's entries applied. Entries for unknown commands are left out. */
export function resolveKeymap(
  user: readonly UserBinding[],
  defaults: readonly Binding[] = DEFAULT_KEYMAP,
): Binding[] {
  const mine = new Set(user.map((b) => actionId(b.command, b.args)));
  const out = defaults.filter(
    (b) => !mine.has(actionId(b.command, b.args)) && runnable(b.command, b.args),
  );
  for (const b of user) {
    if (b.key === null || !runnable(b.command, b.args)) continue;
    const when = b.when ?? inheritedWhen(b.command, b.args, defaults);
    out.push({ key: b.key, command: b.command, ...(b.args ? { args: b.args } : {}), when });
  }
  return out;
}

/**
 * Two bindings collide when one key sequence equals or begins the other and both can be active at
 * once (keybindings.md §4).
 */
export function collide(a: Binding, b: Binding): boolean {
  const ka = a.key.split(' ');
  const kb = b.key.split(' ');
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) if (ka[i] !== kb[i]) return false;
  return whenOverlap(a.when, b.when);
}

/** The bindings of other actions that `b` collides with. */
export const conflictsOf = (b: Binding, keymap: readonly Binding[]): Binding[] =>
  keymap.filter(
    (o) => actionId(o.command, o.args) !== actionId(b.command, b.args) && collide(b, o),
  );

export type Match = 'none' | 'pending' | Binding;

/**
 * What the strokes pressed so far do: a chord still being typed, a binding to run (a later one
 * wins, so the user's beat the defaults), or nothing.
 */
export function matchKeys(
  keymap: readonly Binding[],
  strokes: readonly string[],
  c: KeyContext,
): Match {
  const seq = strokes.join(' ');
  let exact: Binding | undefined;
  for (const b of keymap) {
    if (!whenHolds(b.when, c)) continue;
    if (b.key.startsWith(`${seq} `)) return 'pending';
    if (b.key === seq) exact = b;
  }
  return exact ?? 'none';
}

/** A problem with a keymap written as JSON: where (`0.key`), and which `shortcuts.error.*` text. */
export interface KeymapError {
  at: string;
  error: 'json' | 'list' | 'key' | 'when' | 'extra' | 'invalid' | 'unknown' | 'args';
  command?: string;
}

/** Problems with a keymap the user wrote as JSON; empty when it can be saved. */
export function keymapErrors(json: string): KeymapError[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [{ at: '', error: 'json' }];
  }
  const parsed = UserKeymapSchema.safeParse(raw);
  if (!parsed.success)
    return parsed.error.issues.map((i): KeymapError => {
      const at = i.path.map(String).join('.');
      const field = i.path.at(-1);
      if (i.path.length === 0) return { at, error: 'list' };
      if (i.code === 'unrecognized_keys') return { at, error: 'extra' };
      return { at, error: field === 'key' || field === 'when' ? field : 'invalid' };
    });
  return parsed.data.flatMap((b, i): KeymapError[] => {
    const def = commandById.get(b.command);
    if (!def) return [{ at: `${String(i)}.command`, error: 'unknown', command: b.command }];
    return def.args.safeParse(b.args ?? {}).success
      ? []
      : [{ at: `${String(i)}.args`, error: 'args', command: b.command }];
  });
}
