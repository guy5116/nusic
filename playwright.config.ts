import { defineConfig } from '@playwright/test';
import { useRunTmp } from './tests/run-tmp';

useRunTmp('nusic-playwright-');

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 1,
  // `github` turns failures into annotations, readable without access to the job logs.
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  outputDir: '.artifacts/e2e',
});
