// The waveform switch stops the cost, not only the drawing (ADR-560): with `layout.waveform` off,
// a new song asks main for nothing, so no peaks are read and no chapter read (ffprobe) starts.
import { expect, it, vi } from 'vitest';

const get = vi.fn(() => new Promise(() => undefined));
const pending = (): Promise<never> => new Promise(() => undefined);
vi.stubGlobal('document', { hidden: false, addEventListener: () => undefined });
vi.stubGlobal('window', {
  addEventListener: () => undefined,
  nusic: {
    on: () => () => undefined,
    player: { snapshot: pending },
    library: { trackSummaries: pending },
    settings: { getAll: pending },
    waveform: { get },
  },
});
const { useSettings } = await import('./settings');
const { usePlayer } = await import('./player');
await import('./waveform');

const play = (trackId: number): void => {
  usePlayer.setState((s) => ({ deck: { ...s.deck, trackId } }));
};

it('asks for a song’s waveform only while the setting is on', () => {
  useSettings.setState({ 'layout.waveform': false });
  play(5);
  play(6);
  expect(get).not.toHaveBeenCalled();
  useSettings.setState({ 'layout.waveform': true });
  expect(get).toHaveBeenCalledExactlyOnceWith({ trackId: 6 });
  play(7);
  expect(get).toHaveBeenLastCalledWith({ trackId: 7 });
});
