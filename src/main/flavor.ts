// Build flavor baked in at build time (ADR-014): 'dev' for electron-vite dev/build, 'release' or 'e2e' when packaged.
declare const __NUSIC_FLAVOR__: 'dev' | 'release' | 'e2e';
export const FLAVOR: 'dev' | 'release' | 'e2e' = __NUSIC_FLAVOR__;

declare const __NUSIC_VERSION__: string;
/** The app version from package.json, baked in at build time. */
export const APP_VERSION: string = __NUSIC_VERSION__;
