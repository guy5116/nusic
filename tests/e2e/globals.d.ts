// Page globals as seen from Playwright `evaluate` callbacks.
import type { EngineDebug, VizDebug } from '../../src/shared/engine-protocol';
import type { DropApi, NusicApi } from '../../src/shared/ipc/contract';

declare global {
  interface Window {
    nusic: NusicApi & DropApi;
    nusicEngineDebug: EngineDebug;
    nusicVizDebug: VizDebug;
  }
}
