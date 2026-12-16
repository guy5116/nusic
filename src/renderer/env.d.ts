import type { NusicApi } from '../shared/ipc/contract';

declare global {
  const __NUSIC_FLAVOR__: 'dev' | 'release' | 'e2e';
  interface Window {
    nusic: NusicApi;
  }
}
