// phase-5 exit criterion: every user-facing action is a registered command with a palette entry.
// This walks the registry and fails on orphans (ADR-328): a command without a title, without a
// handler in the process it targets, or that nothing in the palette can run.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandById, commandList, originAllows, type CommandOrigin } from '../../shared/commands';
import { hasKey } from '../../shared/i18n';
import { DEFAULT_KEYMAP } from '../../shared/keymap';
import { paletteArgs, REACHED_BY } from '../../shared/palette';

const src = join(import.meta.dirname, '../..');
function sources(dir: string): string {
  return readdirSync(join(src, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => readFileSync(join(src, dir, f), 'utf8'))
    .join('\n');
}
const code = { main: sources('main'), engine: sources('engine'), ui: sources('renderer') };
const palette = readFileSync(join(src, 'renderer/app/Palette.tsx'), 'utf8');
const handled = (target: 'main' | 'engine' | 'ui', id: string): boolean => {
  const q = id.replaceAll('.', '\\.');
  const pattern = {
    main: new RegExp(`onMainCommand\\(\\s*'${q}'`),
    engine: new RegExp(`case '${q}':`),
    ui: new RegExp(`onUiCommand\\(\\s*'${q}'`),
  }[target];
  return pattern.test(code[target]);
};

describe('the command registry', () => {
  it('has no orphans', () => {
    const orphans: string[] = [];
    for (const c of commandList) {
      if (!hasKey(c.titleKey)) orphans.push(`${c.id}: no title`);
      if (!handled(c.target, c.id)) orphans.push(`${c.id}: no ${c.target} handler`);
      const bound = DEFAULT_KEYMAP.some((b) => b.command === c.id && b.args);
      if (!paletteArgs(c)?.length && !(c.id in REACHED_BY) && !bound)
        orphans.push(`${c.id}: no palette entry (add args the palette can offer, or REACHED_BY)`);
    }
    expect(orphans).toEqual([]);
  });

  it('routes every REACHED_BY entry through a palette entry or palette commands', () => {
    for (const [id, via] of Object.entries(REACHED_BY)) {
      expect(commandById.has(id), id).toBe(true);
      if (via.startsWith('remote:')) {
        // Only the LAN remote runs it (ADR-353): its origin must be allowed to.
        const origin = via.slice('remote:'.length).trim() as CommandOrigin;
        expect(['remote', 'guest'], id).toContain(origin);
        expect(originAllows(origin, id), id).toBe(true);
        continue;
      }
      if (via.startsWith('palette:')) {
        // A per-item palette entry: Palette.tsx dispatches the command by its ID.
        expect(palette, `${id}: no palette entry dispatches it`).toContain(`'${id}'`);
        continue;
      }
      // Commands named as the route must exist and run from the palette themselves.
      const parts = via.match(/\b[a-z]+\.[A-Za-z.]+\b/g) ?? [];
      expect(parts.length, `${id}: route names no command`).toBeGreaterThan(0);
      for (const part of parts) {
        const def = commandById.get(part);
        expect(def && paletteArgs(def)?.length, `${id} via ${part}`).toBeTruthy();
      }
    }
  });
});

describe('paletteArgs', () => {
  const of = (id: string) => {
    const def = commandById.get(id);
    if (!def) throw new Error(id);
    return paletteArgs(def);
  };
  it('offers commands without args as they are', () => {
    expect(of('playback.toggle')).toEqual([{}]);
    expect(of('edit.undo')).toEqual([{}]); // its arg is optional
  });
  it('offers one entry per choice of a required enum', () => {
    expect(of('library.addFolder')).toEqual([{ mode: 'watched' }, { mode: 'managed' }]);
    expect(of('tools.install')?.map((a) => a.tool)).toEqual(['yt-dlp', 'ffmpeg', 'deno']);
  });
  it('offers nothing for args it would have to invent', () => {
    expect(of('queue.add')).toBeNull();
    expect(of('nav.go')).toBeNull();
    expect(of('player.seek')).toBeNull();
  });
});
