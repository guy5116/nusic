// npm run smoke — launches the packaged release build with --smoke-test and waits for NUSIC_READY.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { APP_NAME, APP_SLUG, READY_SENTINEL } from '../src/shared/constants';

const base = join(import.meta.dirname, '../release/release');
const candidates = [
  join(base, 'linux-unpacked', APP_SLUG),
  join(base, 'win-unpacked', `${APP_NAME}.exe`),
  join(base, 'mac', `${APP_NAME}.app`, 'Contents', 'MacOS', APP_NAME),
];
const bin = candidates.find((c) => existsSync(c));
if (!bin) {
  console.error('smoke: no packaged release build found. Run npm run package first.');
  process.exit(1);
}

const child = spawn(bin, ['--smoke-test'], { stdio: ['ignore', 'pipe', 'inherit'] });
let ready = false;
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk: string) => {
  process.stdout.write(chunk);
  if (chunk.includes(READY_SENTINEL)) ready = true;
});
const timer = setTimeout(() => {
  console.error('smoke: timed out after 60 s');
  child.kill();
  process.exit(1);
}, 60_000);
child.on('exit', (code) => {
  clearTimeout(timer);
  if (code === 0 && ready) {
    console.log('smoke: ok');
    process.exit(0);
  }
  console.error(`smoke: failed (exit ${String(code)}, ready=${String(ready)})`);
  process.exit(1);
});
