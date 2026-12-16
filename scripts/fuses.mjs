// The fuse matrix from docs/spec/security.md §2, shared by electron-builder's afterPack and fuses:check.
import { FuseV1Options } from '@electron/fuses';

const common = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
};

export const fuseMatrix = {
  release: { ...common, [FuseV1Options.EnableNodeCliInspectArguments]: false },
  e2e: { ...common, [FuseV1Options.EnableNodeCliInspectArguments]: true },
};

/** Path of the Electron binary inside an unpacked build directory. */
export function electronBinary(appOutDir, platform, productFilename, executableName) {
  if (platform === 'win32') return `${appOutDir}/${productFilename}.exe`;
  if (platform === 'darwin') return `${appOutDir}/${productFilename}.app`;
  return `${appOutDir}/${executableName}`;
}
