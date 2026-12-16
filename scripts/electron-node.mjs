// Runs a Node script on Electron's own Node runtime, so native modules (better-sqlite3)
// load with the same ABI the app uses. Usage: node scripts/electron-node.mjs <script> [...args]
import { spawnSync } from 'node:child_process';
import electronPath from 'electron';

const result = spawnSync(String(electronPath), process.argv.slice(2), {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
process.exit(result.status ?? 1);
