// What main says about this run: whether it is safe mode, and the window's chrome as made
// (ADR-425). Asked once; neither changes until a restart.
import { create } from 'zustand';
import type { Chrome } from '../../shared/windows';

interface AppState {
  /** Null until main answers. */
  chrome: Chrome | null;
  safeMode: boolean;
}

export const useApp = create<AppState>()(() => ({ chrome: null, safeMode: false }));

void window.nusic.app
  .info({})
  .then((r) => {
    if (r.ok) useApp.setState({ chrome: r.value.window, safeMode: r.value.safeMode });
  })
  .catch(() => undefined);
