import { describe, expect, it } from 'vitest';
import { commandList, originAllows, type CommandOrigin } from '../../shared/commands';
import { dispatch, onMainCommand, setDispatchTransport } from './dispatcher';

const forwarded: { target: string; id: string; args: unknown }[] = [];
let uiOpen = false;
let shown = 0;
setDispatchTransport({
  forward: (target, id, args) => {
    if (target === 'ui' && !uiOpen) return false;
    forwarded.push({ target, id, args });
    return true;
  },
  showUi: () => {
    uiOpen = true;
    shown++;
    return Promise.resolve(true);
  },
});

describe('dispatch', () => {
  it('runs main handlers with validated args', async () => {
    let ran = false;
    onMainCommand('window.show', () => {
      ran = true;
    });
    expect((await dispatch('window.show', {}, 'cli')).ok).toBe(true);
    expect(ran).toBe(true);
  });

  it('forwards engine commands and rejects invalid args', async () => {
    expect((await dispatch('player.seek', { by: -5 }, 'mpris')).ok).toBe(true);
    expect(forwarded.at(-1)).toEqual({ target: 'engine', id: 'player.seek', args: { by: -5 } });
    for (const [id, args] of [
      ['playback.playTrack', { trackId: '../x' }],
      ['player.volume', { to: 2 }],
      ['player.seek', { to: Number.POSITIVE_INFINITY }],
      ['queue.remove', { keys: ['../1'] }],
      ['queue.playContext', { source: { kind: 'album', name: 'A' }, trackIds: [1], index: 1 }],
    ] as const) {
      const bad = await dispatch(id, args, 'palette');
      expect(bad).toMatchObject({ ok: false, error: { code: 'CMD_INVALID_ARGS' } });
    }
  });

  it('opens the UI for ui commands that need it', async () => {
    uiOpen = false;
    expect((await dispatch('import.openSheet', { url: 'https://x' }, 'deeplink', 0)).ok).toBe(true);
    expect(uiOpen).toBe(true);
  });

  it('shows a hidden window before a command from outside that needs it', async () => {
    uiOpen = true;
    shown = 0;
    expect((await dispatch('import.openSheet', {}, 'cli')).ok).toBe(true);
    expect(shown).toBe(1);
    // The window's own commands find it in front; others don't need it.
    expect((await dispatch('import.openSheet', {}, 'palette')).ok).toBe(true);
    expect((await dispatch('review.pick', { n: 1 }, 'tray')).ok).toBe(true);
    expect(shown).toBe(1);
  });

  it('enforces origin allowlists', async () => {
    for (const id of ['window.close', 'app.quit', 'playback.toggle', 'nav.go']) {
      expect(await dispatch(id, {}, 'deeplink', 100_000)).toMatchObject({
        ok: false,
        error: { code: 'CMD_FORBIDDEN' },
      });
    }
    for (const [id, origin] of [
      ['queue.clear', 'remote'],
      ['remote.revoke', 'remote'],
      ['party.request', 'remote'],
      ['playback.toggle', 'guest'],
      ['queue.add', 'guest'],
      ['party.approve', 'guest'],
    ] as const)
      expect(await dispatch(id, {}, origin), `${origin} ${id}`).toMatchObject({
        ok: false,
        error: { code: 'CMD_FORBIDDEN' },
      });
    expect(await dispatch('app.quit', {}, 'remote')).toMatchObject({
      ok: false,
      error: { code: 'CMD_FORBIDDEN' },
    });
    expect(await dispatch('app.quit', {}, 'mpris')).toMatchObject({
      ok: false,
      error: { code: 'CMD_FORBIDDEN' },
    });
  });

  it('rate limits deep links', async () => {
    const t = 1_000_000;
    const results = await Promise.all(
      [0, 1, 2, 3].map((i) => dispatch('import.openSheet', {}, 'deeplink', t + i)),
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
  });

  it('refuses unknown commands', async () => {
    expect(await dispatch('shell.exec', {}, 'palette')).toMatchObject({
      ok: false,
      error: { code: 'CMD_UNKNOWN' },
    });
  });
});

describe('originAllows', () => {
  it('limits deeplink and clipboard to import.openSheet and guests to party.request', () => {
    for (const c of commandList) {
      expect(originAllows('deeplink', c.id)).toBe(c.id === 'import.openSheet');
      expect(originAllows('clipboard', c.id)).toBe(c.id === 'import.openSheet');
      expect(originAllows('guest', c.id)).toBe(c.id === 'party.request');
    }
    const all: CommandOrigin[] = ['palette', 'keybinding', 'menu', 'tray'];
    for (const o of all) expect(originAllows(o, 'app.quit')).toBe(true);
  });

  it('lets a paired phone reach transport and Up Next only, and nothing of its own (5.5)', () => {
    const remote = commandList.filter((c) => originAllows('remote', c.id)).map((c) => c.id);
    expect(remote.sort()).toEqual(
      [
        'playback.pause',
        'playback.play',
        'playback.playTrack',
        'playback.stop',
        'playback.toggle',
        'queue.add',
        'queue.next',
        'queue.previous',
      ].sort(),
    );
    // Not its own pairing, the party's answers, a guest's request, or anything that touches files.
    for (const id of [
      'remote.pair',
      'remote.enable',
      'remote.revoke',
      'party.approve',
      'party.request',
    ])
      expect(originAllows('remote', id), id).toBe(false);
  });

  it('lets OS media controls reach transport only (ADR-007)', () => {
    for (const o of ['mpris', 'smtc'] as const) {
      expect(originAllows(o, 'playback.toggle')).toBe(true);
      expect(originAllows(o, 'queue.next')).toBe(true);
      expect(originAllows(o, 'player.seek')).toBe(true);
      for (const id of ['playback.play', 'playback.pause', 'playback.stop', 'queue.previous'])
        expect(originAllows(o, id)).toBe(true);
      for (const id of [
        'playback.playTrack',
        'player.volume',
        'player.shuffle',
        'player.repeat',
        'queue.clear',
        'queue.playContext',
      ]) {
        expect(originAllows(o, id)).toBe(false);
      }
    }
  });
});

// Audit ST1-3 (ADR-581): the tray, global shortcuts, the CLI and the remote call
// `void dispatch(…)`, so a handler that threw or rejected became main's fatal error.
describe('a handler that fails', () => {
  it('is a failed Result, whatever the origin', async () => {
    onMainCommand('downloads.pause', () => Promise.reject(new Error('ENOSPC')));
    onMainCommand('downloads.resume', () => {
      throw new Error('boom');
    });
    onMainCommand('queue.next', () => Promise.reject(new Error('EACCES')));
    const failed = { ok: false, error: { code: 'INTERNAL', messageKey: 'error.internal' } };
    for (const origin of ['tray', 'keybinding', 'menu'] as const)
      expect(await dispatch('downloads.pause', {}, origin)).toEqual(failed);
    for (const origin of ['cli', 'remote'] as const)
      expect(await dispatch('queue.next', {}, origin)).toEqual(failed);
    expect(await dispatch('downloads.resume', {}, 'palette')).toEqual(failed);
  });
});
