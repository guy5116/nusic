import type { NusicApi } from '../shared/ipc/contract';

declare global {
  interface Window {
    nusic: NusicApi;
  }
}
