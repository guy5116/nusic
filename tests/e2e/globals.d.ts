// Page globals as seen from Playwright `evaluate` callbacks.
import type { NusicApi } from '../../src/shared/ipc/contract';

declare global {
  interface Window {
    nusic: NusicApi;
    nusicEngineDebug: {
      level(): number;
      state(): { paused: boolean; currentTime: number; src: string };
    };
  }
}
