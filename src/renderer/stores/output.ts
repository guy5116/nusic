// Output devices and EQ presets as main resolves them (phase-4 §4.3): loaded once, kept current
// by `output.changed`. The Sound view and the palette read it.
import { create } from 'zustand';
import type { OutputView } from '../../shared/output';

export const useOutput = create<{ view: OutputView | null; pick: number }>()(() => ({
  view: null,
  /** Bumped by `eq.chooseFile`: the Sound view opens its file picker. */
  pick: 0,
}));

window.nusic.on('output.changed', (view) => {
  useOutput.setState({ view });
});
void window.nusic.output.get({}).then((r) => {
  if (r.ok && !useOutput.getState().view) useOutput.setState({ view: r.value });
});
