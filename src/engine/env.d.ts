import type { EngineDebug } from '../shared/engine-protocol';
import type { NusicApi } from '../shared/ipc/contract';

declare global {
  const __NUSIC_FLAVOR__: 'dev' | 'release' | 'e2e';
  interface Window {
    nusic: NusicApi;
    /** Read-only hooks for E2E tests; absent from release builds. */
    nusicEngineDebug?: EngineDebug;
  }
  // Output device selection on the context (Chromium 110+), not yet in TypeScript's DOM lib.
  interface AudioContextOptions {
    sinkId?: string;
  }
  interface AudioContext {
    readonly sinkId: string | { type: 'none' };
    setSinkId(sinkId: string): Promise<void>;
  }
}
