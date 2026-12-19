// Layout commands (phase-6 §6.5): each changes one layout setting. Read-modify-write uses the
// stored value, so a change made in safe mode keeps what safe mode hides (ADR-412).
import {
  MILKDROP_PRESETS,
  moveSidebarItem,
  OFFERED_VISUALIZERS,
  PINNED_MAX,
  toggleSidebarItem,
} from '../../shared/layout';
import { err } from '../../shared/result';
import type { SettingsStore } from '../settings/store';
import { onMainCommand } from './dispatcher';

/** `playlistExists`: whether playlist `id` is still there (smart ones included). */
export function registerLayoutCommands(
  settings: SettingsStore,
  playlistExists: (id: number) => boolean,
): void {
  onMainCommand('view.toggleSidebar', () =>
    settings.set('layout.sidebarCollapsed', !settings.stored('layout.sidebarCollapsed')),
  );
  onMainCommand('view.toggleSidebarItem', ({ item }) =>
    settings.set(
      'layout.sidebarItems',
      toggleSidebarItem(settings.stored('layout.sidebarItems'), item),
    ),
  );
  onMainCommand('view.moveSidebarItem', ({ item, by }) =>
    by === 0
      ? undefined
      : settings.set(
          'layout.sidebarItems',
          moveSidebarItem(settings.stored('layout.sidebarItems'), item, by < 0 ? -1 : 1),
        ),
  );
  onMainCommand('playlist.pin', ({ id }) => {
    if (!playlistExists(id)) return err('PLAYLIST_UNKNOWN', 'error.playlist.unknown');
    // Pins of deleted playlists go here, so they never fill the list unseen.
    const pinned = settings.stored('layout.pinnedPlaylists').filter(playlistExists);
    if (pinned.includes(id)) return undefined;
    if (pinned.length >= PINNED_MAX) return err('PINS_FULL', 'error.layout.pinsFull');
    return settings.set('layout.pinnedPlaylists', [...pinned, id]);
  });
  onMainCommand('playlist.unpin', ({ id }) =>
    settings.set(
      'layout.pinnedPlaylists',
      settings.stored('layout.pinnedPlaylists').filter((x) => x !== id),
    ),
  );
  onMainCommand('view.setBarPreset', ({ preset }) => settings.set('layout.barPreset', preset));
  onMainCommand('view.setBarPosition', ({ position }) =>
    settings.set('layout.barPosition', position),
  );
  onMainCommand('view.setDensity', ({ density }) => settings.set('layout.density', density));
  onMainCommand('view.nextVisualizer', () => {
    const kinds = OFFERED_VISUALIZERS;
    const at = kinds.indexOf(settings.stored('visualizer.stage'));
    return settings.set('visualizer.stage', kinds[(at + 1) % kinds.length] ?? 'none');
  });
  const preset = (by: number) => {
    // No preset ships (ADR-556): nothing to step through.
    if (MILKDROP_PRESETS === 0) return undefined;
    const at = settings.stored('visualizer.milkdropPreset') - 1 + by + MILKDROP_PRESETS;
    return settings.set('visualizer.milkdropPreset', (at % MILKDROP_PRESETS) + 1);
  };
  onMainCommand('view.nextPreset', () => preset(1));
  onMainCommand('view.previousPreset', () => preset(-1));
  onMainCommand('view.setSkin', ({ skin }) => settings.set('appearance.skin', skin));
}
