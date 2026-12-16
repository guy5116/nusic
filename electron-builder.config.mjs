// electron-builder config for both build flavors (ADR-014). NUSIC_FLAVOR=release|e2e.
// Names come from src/shared/constants.ts (imported through Node's type stripping).
import { flipFuses, FuseVersion } from '@electron/fuses';
import {
  APP_ID,
  APP_NAME,
  APP_OWNER,
  APP_SLUG,
  REPO_URL,
  SCHEME_DEEPLINK,
} from './src/shared/constants.ts';
import { electronBinary, fuseMatrix } from './scripts/fuses.mjs';

const flavor = process.env.NUSIC_FLAVOR === 'e2e' ? 'e2e' : 'release';
const suffix = flavor === 'e2e' ? '-e2e' : '';

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: APP_ID,
  productName: APP_NAME,
  executableName: APP_SLUG,
  copyright: `${APP_NAME} contributors`,
  directories: { output: `release/${flavor}`, buildResources: 'resources/build' },
  files: ['out/**/*', 'package.json', '!**/*.map'],
  extraResources: [
    { from: 'resources/licenses', to: 'licenses', filter: ['**/*'] },
    { from: 'src/main/db/migrations', to: 'migrations', filter: ['**/*'] },
  ],
  asar: true,
  asarUnpack: ['**/*.node'],
  artifactName: `\${productName}-\${version}-\${os}-\${arch}${suffix}.\${ext}`,
  protocols: [{ name: APP_NAME, schemes: [SCHEME_DEEPLINK] }],
  linux: {
    target: ['AppImage', 'pacman', 'deb'],
    category: 'Audio',
    maintainer: `${APP_OWNER} <${APP_OWNER}@users.noreply.github.com>`,
    // Deep links: argv after `--` is data, never flags (security.md threat 10).
    executableArgs: ['--'],
    syncDesktopName: true,
    desktop: { entry: { StartupWMClass: APP_SLUG } },
  },
  deb: { packageName: APP_SLUG },
  win: { target: ['nsis', 'portable'] },
  // NSIS and portable are both .exe; distinct names keep one from overwriting the other.
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    artifactName: `\${productName}-\${version}-win-\${arch}-setup${suffix}.\${ext}`,
  },
  portable: { artifactName: `\${productName}-\${version}-win-\${arch}-portable${suffix}.\${ext}` },
  publish: null,
  extraMetadata: { homepage: REPO_URL, desktopName: `${APP_SLUG}.desktop` },
  async afterPack(context) {
    const bin = electronBinary(
      context.appOutDir,
      context.electronPlatformName,
      context.packager.appInfo.productFilename,
      context.packager.executableName,
    );
    await flipFuses(bin, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: context.electronPlatformName === 'darwin',
      ...fuseMatrix[flavor],
    });
  },
};

export default config;
