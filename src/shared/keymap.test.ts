import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hasKey } from './i18n';
import {
  collide,
  compileWhen,
  conflictsOf,
  CONTEXT_KEYS,
  DEFAULT_KEYMAP,
  inheritedWhen,
  isTyping,
  keymapErrors,
  matchKeys,
  parseKeys,
  resolveKeymap,
  strokeOf,
  UserKeymapSchema,
  whenOverlap,
  whenRequires,
  type KeyContext,
} from './keymap';

const ctx = (on: Partial<KeyContext> = {}): KeyContext => ({
  textInput: false,
  listFocus: false,
  hasSelection: false,
  stage: false,
  vim: false,
  modalOpen: false,
  review: false,
  themeEditor: false,
  doctor: false,
  ...on,
});
const press = (
  key: string,
  mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', boolean>> = {},
  code = '',
) =>
  strokeOf({
    key,
    code,
    ctrlKey: mods.ctrl ?? false,
    altKey: mods.alt ?? false,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
  });

describe('key notation', () => {
  it('writes strokes one way: ctrl, alt, shift, then the key', () => {
    expect(parseKeys('Shift+Ctrl+Q')).toBe('ctrl+shift+q');
    expect(parseKeys('cmd+k')).toBe('ctrl+k');
    expect(parseKeys('ArrowLeft')).toBe('left');
    expect(parseKeys('ctrl++')).toBe('ctrl++');
    expect(parseKeys('ctrl+,')).toBe('ctrl+,');
    expect(parseKeys('g   g')).toBe('g g');
    expect(parseKeys('F11')).toBe('f11');
  });

  it('refuses what no key press can make', () => {
    for (const bad of ['', 'ctrl+', 'hyper+k', 'shift+/', 'shift+1', 'g g g', 'ctrl+foo', 'f25'])
      expect(parseKeys(bad), bad).toBeNull();
  });

  it('reads key presses as strokes', () => {
    expect(press('k', { ctrl: true })).toBe('ctrl+k');
    expect(press('K', { ctrl: true, shift: true })).toBe('ctrl+shift+k');
    expect(press('G', { shift: true })).toBe('shift+g');
    expect(press('?', { shift: true })).toBe('?'); // shifted punctuation is the character typed
    expect(press(' ')).toBe('space');
    expect(press('ArrowUp', { alt: true })).toBe('alt+up');
    expect(press('k', { meta: true })).toBe('ctrl+k');
    expect(press('л', { ctrl: true }, 'KeyK')).toBe('ctrl+k'); // a Cyrillic layout
    expect(press('é')).toBe('é');
    expect(press('Shift', { shift: true })).toBeNull();
    expect(press('Dead')).toBeNull();
  });

  it('round-trips every stroke a key press makes', () => {
    const keys = fc.oneof(
      fc.constantFrom(' ', 'ArrowUp', 'Delete', 'F2', 'Enter', 'Escape', 'PageDown', 'ContextMenu'),
      fc.string({ minLength: 1, maxLength: 1 }).filter((k) => /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(k)),
    );
    fc.assert(
      fc.property(keys, fc.boolean(), fc.boolean(), fc.boolean(), (key, ctrl, alt, shift) => {
        const stroke = press(key, { ctrl, alt, shift });
        expect(stroke).not.toBeNull();
        expect(parseKeys(stroke ?? '')).toBe(stroke);
      }),
    );
  });

  it('knows which keys type text', () => {
    for (const k of ['a', 'shift+a', 'space', '/', '?', '+']) expect(isTyping(k), k).toBe(true);
    for (const k of ['ctrl+a', 'alt+a', 'f2', 'delete', 'up', 'ctrl+space'])
      expect(isTyping(k), k).toBe(false);
  });
});

describe('when expressions', () => {
  it('combine context keys with &&, || and !', () => {
    const f = compileWhen('!textInput && (listFocus || vim)');
    expect(f?.(ctx({ listFocus: true }))).toBe(true);
    expect(f?.(ctx({ vim: true }))).toBe(true);
    expect(f?.(ctx({ vim: true, textInput: true }))).toBe(false);
    expect(f?.(ctx())).toBe(false);
    expect(compileWhen('always')?.(ctx())).toBe(true);
  });

  it('refuse unknown keys and broken syntax', () => {
    for (const bad of [
      '',
      'focus',
      'listFocus &&',
      '(vim',
      'vim) ',
      '!',
      'vim & listFocus',
      'vim listFocus',
    ])
      expect(compileWhen(bad), bad).toBeNull();
  });

  it('tell overlapping scopes and required keys apart', () => {
    expect(whenOverlap('!textInput && !modalOpen', 'always')).toBe(true);
    expect(whenOverlap('textInput', '!textInput')).toBe(false);
    // A selection exists only in a focused list.
    expect(whenOverlap('hasSelection', '!listFocus')).toBe(false);
    expect(whenRequires('vim && listFocus && !textInput', 'listFocus')).toBe(true);
    expect(whenRequires('listFocus && hasSelection', 'listFocus')).toBe(true);
    expect(whenRequires('!textInput && !modalOpen', 'listFocus')).toBe(false);
    expect(CONTEXT_KEYS).toHaveLength(9); // the six of keybindings.md, review (3.3), themeEditor (6.2), doctor (4.8)
  });
});

describe('the default keymap', () => {
  it('binds keybindings.md §2 and §3 without a conflict', () => {
    const keymap = resolveKeymap([]);
    expect(keymap).toHaveLength(DEFAULT_KEYMAP.length); // every default's command exists
    expect(keymap.flatMap((b) => conflictsOf(b, keymap))).toEqual([]);
    for (const b of DEFAULT_KEYMAP) {
      expect(parseKeys(b.key), b.key).toBe(b.key);
      expect(compileWhen(b.when), b.when).not.toBeNull();
      // Keys that type text need `!textInput` (keybindings.md §1) or a focused list.
      if (isTyping(b.key.split(' ')[0] ?? ''))
        expect(whenOverlap(b.when, 'textInput && !listFocus'), b.key).toBe(false);
    }
    const key = (command: string) => keymap.find((b) => b.command === command)?.key;
    expect(key('palette.open')).toBe('ctrl+k');
    expect(key('playback.toggle')).toBe('space');
    expect(key('list.first')).toBe('g g');
    expect(key('view.toggleStage')).toBe('f11');
  });

  it('leaves Stage view with Escape only there, and not from a dialog over it (7.1)', () => {
    const keymap = resolveKeymap([]);
    const run = (c: KeyContext) => {
      const m = matchKeys(keymap, ['escape'], c);
      return typeof m === 'string' ? m : m.command;
    };
    expect(run(ctx({ stage: true }))).toBe('view.closeStage');
    expect(run(ctx())).toBe('none');
    expect(run(ctx({ stage: true, modalOpen: true }))).toBe('none');
    expect(matchKeys(keymap, ['f11'], ctx({ stage: true, textInput: true }))).toMatchObject({
      command: 'view.toggleStage',
    });
  });

  it('gives the review queue its own S, N, P, Enter and 1–5 (ADR-170)', () => {
    const keymap = resolveKeymap([]);
    const run = (k: string, c: KeyContext) => {
      const m = matchKeys(keymap, [k], c);
      return typeof m === 'string' ? m : `${m.command}${m.args ? JSON.stringify(m.args) : ''}`;
    };
    expect(run('s', ctx())).toBe('player.shuffle');
    expect(run('s', ctx({ review: true }))).toBe('review.skip');
    expect(run('n', ctx({ review: true }))).toBe('review.next');
    expect(run('p', ctx({ review: true }))).toBe('review.preview');
    expect(run('enter', ctx({ review: true }))).toBe('review.accept');
    expect(run('3', ctx({ review: true }))).toBe('review.pick{"n":3}');
    // Never while typing a search or with a dialog open.
    expect(run('enter', ctx({ review: true, textInput: true }))).toBe('none');
    expect(run('s', ctx({ review: true, modalOpen: true }))).toBe('none');
    expect(run('n', ctx())).toBe('none');
  });
});

describe('user bindings', () => {
  it('replace a command’s default keys, unbind with null and inherit `when`', () => {
    const user = UserKeymapSchema.parse([
      { command: 'playback.toggle', key: 'F5' },
      { command: 'player.toggleMute', key: null },
      { command: 'player.seek', args: { by: 5 }, key: 'l' },
      { command: 'no.such', key: 'x' },
    ]);
    const keymap = resolveKeymap(user);
    const of = (command: string) => keymap.filter((b) => b.command === command);
    expect(of('playback.toggle')).toEqual([
      { key: 'f5', command: 'playback.toggle', when: '!textInput && !modalOpen' },
    ]);
    expect(of('player.toggleMute')).toEqual([]);
    // Only the seek with these args changed; the other seeks keep their keys.
    expect(
      of('player.seek')
        .map((b) => b.key)
        .sort(),
    ).toEqual(['l', 'left', 'shift+left', 'shift+right']);
    expect(of('no.such')).toEqual([]);
    expect(inheritedWhen('palette.open')).toBe('always');
    expect(inheritedWhen('queue.clear')).toBe('always'); // no default: the command's own
  });

  it('report conflicts in an overlapping scope only', () => {
    const keymap = resolveKeymap([]);
    const toggleQueue = (key: string) => ({ key, command: 'view.toggleQueue', when: 'always' });
    expect(conflictsOf(toggleQueue('ctrl+k'), keymap).map((b) => b.command)).toEqual([
      'palette.open',
    ]);
    expect(conflictsOf(toggleQueue('m'), keymap).map((b) => b.command)).toEqual([
      'player.toggleMute',
    ]);
    // A prefix of a chord collides with it.
    expect(conflictsOf(toggleQueue('g'), keymap).map((b) => b.command)).toEqual(['list.first']);
    expect(conflictsOf(toggleQueue('ctrl+shift+u'), keymap)).toEqual([]);
    const list = { key: 'x', command: 'a.b', when: 'listFocus' };
    expect(collide(list, { key: 'x', command: 'c.d', when: '!listFocus' })).toBe(false);
  });

  it('are checked against the registry when written as JSON', () => {
    expect(keymapErrors('[{"command":"palette.open","key":"ctrl+p"}]')).toEqual([]);
    const errors = (json: string) => keymapErrors(json);
    expect(errors('{')).toEqual([{ at: '', error: 'json' }]);
    expect(errors('{"command":"palette.open"}')).toEqual([{ at: '', error: 'list' }]);
    expect(errors('[{"command":"palette.open","key":"shift+/"}]')).toEqual([
      { at: '0.key', error: 'key' },
    ]);
    expect(errors('[{"command":"palette.open","key":"k","when":"bogus"}]')).toEqual([
      { at: '0.when', error: 'when' },
    ]);
    expect(errors('[{"command":"palette.nope","key":"k"}]')).toEqual([
      { at: '0.command', error: 'unknown', command: 'palette.nope' },
    ]);
    expect(errors('[{"command":"player.seek","args":{"by":"x"},"key":"k"}]')).toEqual([
      { at: '0.args', error: 'args', command: 'player.seek' },
    ]);
    expect(errors('[{"command":"palette.open","key":"k","extra":1}]')).toEqual([
      { at: '0', error: 'extra' },
    ]);
    expect(errors('[{"key":"k"}]')).toEqual([{ at: '0.command', error: 'invalid' }]);
    // Every error has its text.
    for (const e of ['json', 'list', 'key', 'when', 'extra', 'invalid', 'unknown', 'args'])
      expect(hasKey(`shortcuts.error.${e}`), e).toBe(true);
  });
});

describe('matching', () => {
  const keymap = resolveKeymap([]);
  it('runs the binding whose `when` holds', () => {
    expect(matchKeys(keymap, ['space'], ctx())).toMatchObject({ command: 'playback.toggle' });
    expect(matchKeys(keymap, ['space'], ctx({ modalOpen: true }))).toBe('none');
    expect(matchKeys(keymap, ['/'], ctx({ textInput: true }))).toBe('none');
    expect(matchKeys(keymap, ['ctrl+f'], ctx({ textInput: true }))).toMatchObject({
      command: 'nav.search',
    });
    // Ctrl+Z undoes theme edits in the theme editor, library edits elsewhere, text in a field.
    expect(matchKeys(keymap, ['ctrl+z'], ctx())).toMatchObject({ command: 'edit.undo' });
    expect(matchKeys(keymap, ['ctrl+z'], ctx({ themeEditor: true }))).toMatchObject({
      command: 'theme.undo',
    });
    expect(matchKeys(keymap, ['ctrl+z'], ctx({ themeEditor: true, textInput: true }))).toBe('none');
    expect(matchKeys(keymap, ['left'], ctx())).toMatchObject({ args: { by: -5 } });
    expect(matchKeys(keymap, ['left'], ctx({ listFocus: true }))).toBe('none');
  });

  it('waits for the rest of a chord', () => {
    const vim = ctx({ vim: true, listFocus: true });
    expect(matchKeys(keymap, ['g'], vim)).toBe('pending');
    expect(matchKeys(keymap, ['g', 'g'], vim)).toMatchObject({ command: 'list.first' });
    expect(matchKeys(keymap, ['shift+g'], vim)).toMatchObject({ command: 'list.last' });
    expect(matchKeys(keymap, ['g'], ctx({ listFocus: true }))).toBe('none'); // Vim off
    expect(matchKeys(keymap, ['d', 'd'], { ...vim, hasSelection: true })).toMatchObject({
      command: 'list.remove',
    });
  });

  it('lets a later binding win', () => {
    const mine = resolveKeymap(UserKeymapSchema.parse([{ command: 'view.toggleQueue', key: 'm' }]));
    expect(matchKeys(mine, ['m'], ctx())).toMatchObject({ command: 'view.toggleQueue' });
  });
});
