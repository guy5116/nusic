import { defineConfig } from 'vitest/config';

// Opt-in tests that hit real sites. Never part of default CI (testing.md §2).
export default defineConfig({
  test: {
    include: ['tests/net/**/*.net.test.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 120_000,
    passWithNoTests: true,
  },
  define: {
    __NUSIC_FLAVOR__: JSON.stringify('dev'),
    __NUSIC_VERSION__: JSON.stringify('0.0.0-test'),
  },
});
