import type { Configuration } from 'electron-builder';

export declare const desktopActions: Record<'PlayPause' | 'Next', { Name: string; Exec: string }>;
export declare const protocolNsh: string;
declare const config: Configuration;
export default config;
