// npm run package | package:e2e — builds with the flavor baked in, then runs electron-builder.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const flavor = process.argv[2] === 'e2e' ? 'e2e' : 'release';
const env = { ...process.env, NUSIC_FLAVOR: flavor };
const run = (script, args) => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', script), ...args], {
    stdio: 'inherit',
    env,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run('node_modules/electron-vite/bin/electron-vite.js', ['build']);
const args = process.argv.slice(3);
run('node_modules/electron-builder/cli.js', [
  '--config',
  'electron-builder.config.mjs',
  // Uploading to GitHub Releases is never implicit (electron-builder publishes on CI or a tag by
  // default once `publish` is set; ADR-525). The maintainer passes --publish to release.
  ...(args.some((a) => a === '-p' || a.startsWith('--publish')) ? [] : ['--publish', 'never']),
  ...args,
]);
