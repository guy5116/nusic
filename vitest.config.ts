import { defineConfig } from 'vitest/config';
import { useRunTmp } from './tests/run-tmp';

useRunTmp('nusic-vitest-');

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    environment: 'node',
    // Native modules are built for Electron's ABI, so tests run under Electron as Node
    // (scripts/vitest-electron.ts). Keep the default forks pool for that reason.
    pool: 'forks',
    testTimeout: 20_000,
  },
  define: {
    __NUSIC_FLAVOR__: JSON.stringify('dev'),
    __NUSIC_VERSION__: JSON.stringify('0.0.0-test'),
  },
  oxc: { jsx: { runtime: 'automatic' } },
});
