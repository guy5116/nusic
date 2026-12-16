import type { FuseV1Options } from '@electron/fuses';

export declare const fuseMatrix: Record<'release' | 'e2e', Partial<Record<FuseV1Options, boolean>>>;
export declare function electronBinary(
  appOutDir: string,
  platform: string,
  productFilename: string,
  executableName: string,
): string;
