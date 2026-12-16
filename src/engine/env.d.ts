import type { EngineDebug } from '../shared/engine-protocol';
import type { NusicApi } from '../shared/ipc/contract';

declare global {
  const __NUSIC_FLAVOR__: 'dev' | 'release' | 'e2e';
  interface Window {
    nusic: NusicApi;
    /** Read-only hooks for E2E tests; absent from release builds. */
    nusicEngineDebug?: EngineDebug;
  }
}
