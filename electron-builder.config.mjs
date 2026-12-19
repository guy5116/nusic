// electron-builder config for both build flavors (ADR-014). NUSIC_FLAVOR=release|e2e.
// Names come from src/shared/constants.ts (imported through Node's type stripping).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

const en = JSON.parse(readFileSync(new URL('./src/shared/i18n/en.json', import.meta.url), 'utf8'));
/** Where pacman and deb install the binary (electron-builder's /opt/<productName>/). */
const installed = `/opt/${APP_NAME}/${APP_SLUG}`;
/**
 * Play/Pause and Next in the launcher's menu (phase-5 §5.1), through the CLI flags that a running
 * Nusic receives by single-instance forwarding. Installed packages only: an AppImage's path isn't
 * known until it runs.
 */
export const desktopActions = {
  PlayPause: { Name: en.cmd.playback.toggle, Exec: `${installed} --toggle` },
  Next: { Name: en.cmd.queue.next, Exec: `${installed} --next` },
};
/**
 * Windows deep links (phase-5 §5.3, ADR-335): the NSIS installer registers `nusic://` for the
 * install's user (or machine) and the uninstaller removes it. As on Linux, everything after `--`
 * is data, never flags (security.md threat 10). The portable build registers nothing.
 */
const schemeKey = `Software\\Classes\\${SCHEME_DEEPLINK}`;
export const protocolNsh = [
  '!macro customInstall',
  `  WriteRegStr SHELL_CONTEXT "${schemeKey}" "" "URL:${APP_NAME}"`,
  `  WriteRegStr SHELL_CONTEXT "${schemeKey}" "URL Protocol" ""`,
  `  WriteRegStr SHELL_CONTEXT "${schemeKey}\\DefaultIcon" "" \`"$appExe",0\``,
  `  WriteRegStr SHELL_CONTEXT "${schemeKey}\\shell\\open\\command" "" \`"$appExe" -- "%1"\``,
  '!macroend',
  '!macro customUnInstall',
  `  DeleteRegKey SHELL_CONTEXT "${schemeKey}"`,
  '!macroend',
  '',
].join('\r\n');
/** Written by afterPack, read when the installer is built. */
const protocolNshPath = `release/${flavor}/protocol.nsh`;

const desktop = { entry: { StartupWMClass: APP_SLUG } };
/**
 * The symbolic icon (ADR-516): GNOME's panels and lists draw it in their own text color. The
 * hicolor sizes come from resources/build/icons; AppImages carry only those.
 */
const symbolic = [
  `${join(import.meta.dirname, 'resources/build/symbolic', `${APP_SLUG}-symbolic.svg`)}=/usr/share/icons/hicolor/symbolic/apps/${APP_SLUG}-symbolic.svg`,
];
const packagedDesktop = {
  entry: { ...desktop.entry, Actions: `${Object.keys(desktopActions).join(';')};` },
  desktopActions,
};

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
    desktop,
  },
  deb: { packageName: APP_SLUG, desktop: packagedDesktop, fpm: symbolic },
  pacman: { desktop: packagedDesktop, fpm: symbolic },
  win: { target: ['nsis', 'portable'] },
  // NSIS and portable are both .exe; distinct names keep one from overwriting the other.
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    artifactName: `\${productName}-\${version}-win-\${arch}-setup${suffix}.\${ext}`,
    include: protocolNshPath,
  },
  portable: { artifactName: `\${productName}-\${version}-win-\${arch}-portable${suffix}.\${ext}` },
  // Release builds write app-update.yml into the app's resources and latest.yml and
  // latest-linux.yml beside the installers, which the AppImage and NSIS installs read to update
  // themselves (ADR-525). Nothing is uploaded unless asked: package.mjs passes --publish never.
  // The e2e flavor is never published and never updates.
  publish: flavor === 'release' ? { provider: 'github', owner: APP_OWNER, repo: APP_SLUG } : null,
  extraMetadata: { homepage: REPO_URL, desktopName: `${APP_SLUG}.desktop` },
  async afterPack(context) {
    if (context.electronPlatformName === 'win32')
      writeFileSync(join(context.outDir, 'protocol.nsh'), protocolNsh);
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
