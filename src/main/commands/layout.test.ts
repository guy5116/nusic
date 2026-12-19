import { describe, expect, it } from 'vitest';
import { commandById } from '../../shared/commands';
import { MILKDROP_PRESETS, OFFERED_VISUALIZERS } from '../../shared/layout';
import { memoryBackend, SettingsStore } from '../settings/store';
import { dispatch } from './dispatcher';
import { registerLayoutCommands } from './layout';

describe.skipIf(MILKDROP_PRESETS > 0)('layout commands while no Milkdrop preset ships', () => {
  it('cycle the visualizers past Milkdrop, and step no preset', async () => {
    const settings = new SettingsStore({
      app: memoryBackend(),
      profile: memoryBackend(),
      library: memoryBackend(),
      device: memoryBackend(),
    });
    await settings.load();
    registerLayoutCommands(settings, () => true);
    expect(OFFERED_VISUALIZERS).not.toContain('milkdrop');
    const seen: string[] = [];
    for (let i = 0; i <= OFFERED_VISUALIZERS.length; i++) {
      expect((await dispatch('view.nextVisualizer', {}, 'keybinding')).ok).toBe(true);
      seen.push(settings.get('visualizer.stage'));
    }
    // Round from none, back to bars.
    expect(seen).toEqual([...OFFERED_VISUALIZERS.slice(1), 'none', 'bars']);

    for (const id of ['view.nextPreset', 'view.previousPreset'] as const) {
      expect((await dispatch(id, {}, 'keybinding')).ok).toBe(true);
      expect(settings.get('visualizer.milkdropPreset')).toBe(1);
      // Not in the palette, which offers only commands whose `when` can hold.
      expect(commandById.get(id)?.when).toBe('!always');
    }
  });
});
