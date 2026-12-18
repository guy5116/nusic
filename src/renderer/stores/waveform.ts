// The playing song's waveform for the seek bar (phase-7 §7.3): asked for when the deck's song
// changes, and again when main says its peaks or chapters just arrived (`waveform.changed`). The
// bar and Stage view share it. Nothing is asked for while `layout.waveform` is off. UI window
// only: the mini player has no waveform.
import { create } from 'zustand';
import type { Waveform } from '../../shared/player';
import { usePlayer } from './player';
import { useSettings } from './settings';

export const useWaveform = create<{ trackId: number | null; wave: Waveform | null }>(() => ({
  trackId: null,
  wave: null,
}));

const on = (): boolean => useSettings.getState()['layout.waveform'];

async function load(trackId: number): Promise<void> {
  const r = await window.nusic.waveform.get({ trackId });
  // A late answer for a song that is no longer playing is dropped.
  if (r.ok && useWaveform.getState().trackId === trackId) useWaveform.setState({ wave: r.value });
}

function follow(trackId: number | null): void {
  if (trackId === useWaveform.getState().trackId) return;
  useWaveform.setState({ trackId, wave: null });
  if (trackId !== null && on()) void load(trackId);
}

follow(usePlayer.getState().deck.trackId);
usePlayer.subscribe((s) => {
  follow(s.deck.trackId);
});
useSettings.subscribe((s, before) => {
  const id = useWaveform.getState().trackId;
  if (s['layout.waveform'] && !before['layout.waveform'] && id !== null) void load(id);
});
window.nusic.on('waveform.changed', ({ trackId }) => {
  if (trackId === useWaveform.getState().trackId && on()) void load(trackId);
});
