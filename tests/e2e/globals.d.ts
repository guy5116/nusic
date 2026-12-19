// Page globals as seen from Playwright `evaluate` callbacks.
import type { EngineDebug, VizDebug } from '../../src/shared/engine-protocol';
import type { DropApi, NusicApi } from '../../src/shared/ipc/contract';
import type { VizFrameDebug } from '../../src/shared/viz-frame';

declare global {
  interface Window {
    nusic: NusicApi & DropApi;
    nusicEngineDebug: EngineDebug;
    nusicVizDebug: VizDebug;
    /** In the Milkdrop frame (nusic-viz://). */
    nusicVizFrameDebug: VizFrameDebug;
  }
}
