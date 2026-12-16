// The sidebar's playlists (phase-1 §1.6), reloaded whenever main says they changed. `version`
// bumps on every change, so an open playlist reloads too.
import { create } from 'zustand';
import type { PlaylistRow } from '../../shared/library';

interface PlaylistsStore {
  list: PlaylistRow[];
  version: number;
}

export const usePlaylists = create<PlaylistsStore>()(() => ({ list: [], version: 0 }));

let latest = 0;
function load(): void {
  const n = ++latest;
  void window.nusic.playlists.list({}).then((r) => {
    if (r.ok && n === latest) usePlaylists.setState({ list: r.value.playlists });
  });
}

window.nusic.on('library.changed', ({ kinds }) => {
  if (!kinds.includes('playlists')) return;
  usePlaylists.setState((s) => ({ version: s.version + 1 }));
  load();
});
load();
