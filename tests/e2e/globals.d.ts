// Page globals as seen from Playwright `evaluate` callbacks.
import type { EngineDebug } from '../../src/shared/engine-protocol';
import type { NusicApi } from '../../src/shared/ipc/contract';

declare global {
  interface Window {
    nusic: NusicApi;
    nusicEngineDebug: EngineDebug;
  }
}
