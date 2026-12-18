import type { DropApi, NusicApi } from '../shared/ipc/contract';
import type { VizDebug } from '../shared/engine-protocol';

declare global {
  const __NUSIC_FLAVOR__: 'dev' | 'release' | 'e2e';
  /** One face of an installed font (Local Font Access; not yet in TypeScript's DOM types). */
  interface FontData {
    readonly family: string;
  }
  interface Window {
    nusic: NusicApi & DropApi;
    /** Installed fonts; the UI may list them (the local-fonts check, ADR-011). */
    queryLocalFonts?: () => Promise<FontData[]>;
    /** Visualizer test hooks; absent from release builds. */
    nusicVizDebug?: VizDebug;
  }
}
