// npm run fuses:check — asserts the fuse matrix (security.md §2) on every built flavor present,
// and that test hooks are compiled out of release builds.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { APP_NAME, APP_SLUG } from '../src/shared/constants';
import { electronBinary, fuseMatrix } from './fuses.mjs';

// `-- --all` (CI) fails unless both flavors were built and checked.
const requireAll = process.argv.includes('--all');
let failures = 0;
let checked = 0;
const flavorsSeen = new Set<string>();
for (const flavor of ['release', 'e2e'] as const) {
  const dir = join(import.meta.dirname, '../release', flavor);
  if (!existsSync(dir)) continue;
  for (const unpacked of readdirSync(dir).filter((d) => d.endsWith('-unpacked'))) {
    const platform = unpacked.startsWith('win')
      ? 'win32'
      : unpacked.startsWith('mac')
        ? 'darwin'
        : 'linux';
    const bin = electronBinary(join(dir, unpacked), platform, APP_NAME, APP_SLUG);
    const wire = await getCurrentFuseWire(bin);
    const expected = fuseMatrix[flavor];
    const options = Object.values(FuseV1Options).filter(
      (v): v is FuseV1Options => typeof v === 'number',
    );
    for (const opt of options) {
      const want = expected[opt];
      if (want === undefined) continue;
      const state = wire[opt];
      const name = FuseV1Options[opt];
      if (state !== FuseState.ENABLE && state !== FuseState.DISABLE) {
        failures++;
        console.error(`✗ ${flavor}/${unpacked}: fuse ${name} not set explicitly`);
        continue;
      }
      const got = state === FuseState.ENABLE;
      if (got !== want) {
        failures++;
        console.error(
          `✗ ${flavor}/${unpacked}: ${name} is ${got ? 'on' : 'off'}, expected ${want ? 'on' : 'off'}`,
        );
      }
    }
    // asar stores files uncompressed, so the bundles' text can be searched in place. The e2e
    // flavor must contain the hooks, which proves the search reads the right bytes.
    const asar = readFileSync(
      platform === 'darwin'
        ? join(dir, unpacked, `${APP_NAME}.app`, 'Contents', 'Resources', 'app.asar')
        : join(dir, unpacked, 'resources', 'app.asar'),
    );
    for (const marker of [
      'nusicEngineDebug',
      'nusicVizDebug',
      'nusicVizFrameDebug',
      'nusicSkinFrameDebug',
      '"/gallery"',
    ]) {
      const present = asar.includes(marker);
      if (present !== (flavor === 'e2e')) {
        failures++;
        console.error(
          `✗ ${flavor}/${unpacked}: ${marker} is ${present ? 'present' : 'missing'} in app.asar`,
        );
      }
    }
    checked++;
    flavorsSeen.add(flavor);
    console.log(`✓ checked ${flavor}/${unpacked}`);
  }
}
if (checked === 0) {
  console.error('fuses:check: no packaged builds found under release/. Run npm run package first.');
  process.exit(1);
}
if (requireAll && flavorsSeen.size < 2) {
  console.error(`fuses:check --all: only ${[...flavorsSeen].join(', ')} was built.`);
  process.exit(1);
}
process.exit(failures ? 1 : 0);
