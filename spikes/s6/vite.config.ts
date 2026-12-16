// Standalone build for the S6 harness; never touches the app's out/.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  // The fallback dependency lives in spikes/s6/node_modules; React must stay the root copy.
  resolve: { dedupe: ['react', 'react-dom'] },
  oxc: { jsx: { runtime: 'automatic' } },
  build: {
    outDir: resolve(import.meta.dirname, 'out/renderer'),
    emptyOutDir: true,
    modulePreload: false,
    minify: process.env.S6_MINIFY !== '0',
  },
});
