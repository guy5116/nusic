import { describe, expect, it } from 'vitest';
import { desktopActions } from '../../../electron-builder.config.mjs';
import { commandById, originAllows } from '../../shared/commands';
import { GLOBAL_ACCELERATOR } from '../../shared/settings';
import { parseArgv } from '../cli';
import { GLYPHS, rasterize } from './icons';
import { startMode, trayMenu, type NowPlaying } from './shell';

const playing: NowPlaying = {
  trackId: 7,
  playing: true,
  title: 'Small Hours',
  artist: 'Ann',
  position: 10,
  duration: 180,
};

describe('the tray menu', () => {
  it('shows what plays, then transport, window and quit commands that exist', () => {
    const items = trayMenu(playing, false);
    expect(items[0]).toEqual({ kind: 'label', label: 'Small Hours — Ann' });
    const commands = items.flatMap((i) => (i.kind === 'command' ? [i] : []));
    expect(commands.map((c) => c.id)).toEqual([
      'playback.toggle',
      'queue.next',
      'queue.previous',
      'window.show',
      'mini.toggle',
      'app.quit',
    ]);
    expect(commands[0]?.label).toBe('Pause');
    for (const c of commands) {
      expect(commandById.has(c.id)).toBe(true);
      expect(originAllows('tray', c.id)).toBe(true);
    }
    expect(commands.find((c) => c.id === 'mini.toggle')?.checked).toBe(false);
  });

  it('greys out transport with nothing loaded, and offers Play when paused', () => {
    const idle = trayMenu({ ...playing, trackId: null, playing: false }, true);
    expect(idle[0]).toEqual({ kind: 'label', label: 'Nothing playing' });
    const toggle = idle.find((i) => i.kind === 'command' && i.id === 'playback.toggle');
    expect(toggle).toMatchObject({ label: 'Play', enabled: false });
    expect(idle.find((i) => i.kind === 'command' && i.id === 'mini.toggle')).toMatchObject({
      checked: true,
    });
    expect(trayMenu({ ...playing, artist: null }, false)[0]).toEqual({
      kind: 'label',
      label: 'Small Hours',
    });
  });

  it('switches profiles from a submenu once there is more than one (phase-6 §6.6)', () => {
    const submenu = (names: string[]) =>
      trayMenu(playing, false, { active: 'Night', names }).find((i) => i.kind === 'submenu');
    expect(submenu(['Default'])).toBeUndefined();
    const menu = submenu(['Default', 'Night']);
    expect(menu).toMatchObject({ label: 'Profile' });
    const items = menu?.kind === 'submenu' ? menu.items : [];
    expect(items).toEqual([
      {
        kind: 'command',
        id: 'profile.switch',
        args: { name: 'Default' },
        label: 'Default',
        enabled: true,
        checked: false,
        radio: true,
      },
      {
        kind: 'command',
        id: 'profile.switch',
        args: { name: 'Night' },
        label: 'Night',
        enabled: true,
        checked: true,
        radio: true,
      },
    ]);
    expect(originAllows('tray', 'profile.switch')).toBe(true);
  });
});

describe('start minimized', () => {
  it('hides only when a tray can bring the window back', () => {
    expect(startMode(false, true)).toBe('normal');
    expect(startMode(true, true)).toBe('hidden');
    expect(startMode(true, false)).toBe('minimized');
  });
});

describe('the mini origin', () => {
  it('reaches transport and window commands only', () => {
    for (const id of ['playback.toggle', 'queue.next', 'player.seek', 'window.show', 'mini.toggle'])
      expect(originAllows('mini', id), id).toBe(true);
    for (const id of ['library.addFolder', 'tools.install', 'app.quit', 'queue.clear', 'nav.go'])
      expect(originAllows('mini', id), id).toBe(false);
  });
});

describe('global shortcut keys', () => {
  it('need a modifier other than Shift, and never take media or volume keys', () => {
    for (const ok of ['', 'Ctrl+Alt+P', 'CommandOrControl+Shift+Space', 'Super+F9', 'Alt+Right'])
      expect(GLOBAL_ACCELERATOR.test(ok), ok).toBe(true);
    for (const bad of [
      'P',
      'Shift+P',
      'MediaPlayPause',
      'Ctrl+MediaNextTrack',
      'Ctrl+VolumeUp',
      'Ctrl+',
      'ctrl+p',
      'Ctrl+Alt+P\n',
    ])
      expect(GLOBAL_ACCELERATOR.test(bad), bad).toBe(false);
  });
});

describe('the Linux launcher actions', () => {
  it('run CLI flags that dispatch play/pause and next', () => {
    const run = (exec: string) => parseArgv(['nusic', ...exec.split(' ').slice(1)]);
    expect(run(desktopActions.PlayPause.Exec)).toEqual([
      { id: 'playback.toggle', args: {}, origin: 'cli' },
    ]);
    expect(run(desktopActions.Next.Exec)).toEqual([{ id: 'queue.next', args: {}, origin: 'cli' }]);
  });
});

describe('the glyphs', () => {
  it('rasterize to premultiplied BGRA with soft edges, in the requested ink', () => {
    for (const glyph of Object.keys(GLYPHS) as (keyof typeof GLYPHS)[]) {
      const px = rasterize(glyph, 32, [255, 255, 255]);
      expect(px.length).toBe(32 * 32 * 4);
      const alphas = new Set<number>();
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] ?? 0;
        alphas.add(a);
        // Premultiplied white: every channel equals alpha.
        expect([px[i], px[i + 1], px[i + 2]]).toEqual([a, a, a]);
      }
      expect(alphas.has(0) && alphas.has(255), glyph).toBe(true);
      expect(alphas.size, `${glyph} is anti-aliased`).toBeGreaterThan(4);
    }
    const black = rasterize('play', 16, [0, 0, 0]);
    expect(black.some((v, i) => i % 4 !== 3 && v !== 0)).toBe(false);
    // The play triangle points right: more ink in the left half than the right.
    const ink = (from: number, to: number) => {
      let sum = 0;
      for (let y = 0; y < 16; y++)
        for (let x = from; x < to; x++) sum += black[(y * 16 + x) * 4 + 3] ?? 0;
      return sum;
    };
    expect(ink(0, 8)).toBeGreaterThan(ink(8, 16));
  });

  it("ink the tray's mark at each size the tray asks for, and at no other", () => {
    for (const size of [16, 22, 32, 44]) {
      const px = rasterize('mark', size, [255, 255, 255]);
      const alphas = new Set(px.filter((_, i) => i % 4 === 3));
      expect(alphas.has(0) && alphas.has(255), String(size)).toBe(true);
      expect(alphas.size, `${String(size)} px is anti-aliased`).toBeGreaterThan(4);
    }
    expect(() => rasterize('mark', 20, [0, 0, 0])).toThrow();
  });
});
