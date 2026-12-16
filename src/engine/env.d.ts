import type { EngineDebug } from '../shared/engine-protocol';
import type { NusicApi } from '../shared/ipc/contract';

declare global {
  interface Window {
    nusic: NusicApi;
    /** Read-only diagnostics used by E2E tests and Diagnostics. */
    nusicEngineDebug: EngineDebug;
  }
}
