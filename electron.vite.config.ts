import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { butterchurnWithoutPhotos } from './scripts/butterchurn-texture';
import { licenses } from './scripts/licenses';
import { webampWithoutBaseSkin } from './scripts/webamp-base';
import { DEV_STYLE_NONCE } from './src/shared/dev';

const r = (p: string): string => resolve(import.meta.dirname, p);
const { version } = JSON.parse(readFileSync(r('package.json'), 'utf8')) as { version: string };
const flavor = JSON.stringify(process.env.NUSIC_FLAVOR ?? 'dev');

export default defineConfig(({ command }) => ({
  main: {
    plugins: [licenses(r('.'))],
    define: {
      __NUSIC_FLAVOR__: flavor,
      // app.getVersion() is unreliable when unpackaged; the version comes from package.json.
      __NUSIC_VERSION__: JSON.stringify(version),
    },
    build: {
      // drizzle-orm loads ~130 ESM files under a 179 KB package.json, which Node's loader
      // re-reads for each: ~66 MB of startup garbage that grows main's V8 young generation to its
      // 64 MB cap for the first half minute. Bundled, Node never reads it (ADR-050).
      externalizeDeps: { exclude: ['drizzle-orm'] },
      rolldownOptions: {
        input: {
          index: r('src/main/index.ts'),
          // The scanner utility process (architecture.md §1).
          scanner: r('src/utility/scanner.ts'),
          // The tagger utility process (ADR-009).
          tagger: r('src/utility/tagger.ts'),
          // The parser utility: playlist files and pasted lists (ADR-150).
          parser: r('src/utility/parser.ts'),
          // The prober utility: the Library Doctor's audio hashes, seek headers and splices (ADR-291).
          prober: r('src/utility/prober.ts'),
          // The analyzer utility: loudness analysis and chapter reads start their tools here (ADR-535).
          analyzer: r('src/utility/analyzer.ts'),
          // The worker that runs slow reads (the Doctor's checks, stats, smart playlists) over a
          // read-only connection (ADR-465).
          'db-reader': r('src/main/db/reader.ts'),
          // The worker that verifies managed tool trees (ADR-083).
          'tool-verify': r('src/main/tools/tree.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [licenses(r('.'))],
    // Sandboxed preloads must be single CommonJS files with no shared chunks.
    build: {
      isolatedEntries: true,
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          ui: r('src/preload/ui.ts'),
          mini: r('src/preload/mini.ts'),
          engine: r('src/preload/engine.ts'),
          tasks: r('src/preload/tasks.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    // Webamp's copy of Winamp's base skin is left out (ADR-497), and butterchurn's photo (ADR-558).
    plugins: [licenses(r('.')), webampWithoutBaseSkin(), butterchurnWithoutPhotos()],
    root: r('src'),
    // Test hooks and the component gallery are compiled out of release builds.
    define: { __NUSIC_FLAVOR__: flavor },
    // Lets Vite's dev server inject <style> tags under the strict CSP (ADR-019). Dev only.
    ...(command === 'serve' ? { html: { cspNonce: DEV_STYLE_NONCE } } : {}),
    build: {
      modulePreload: false,
      rolldownOptions: {
        input: {
          ui: r('src/renderer/index.html'),
          mini: r('src/mini/index.html'),
          engine: r('src/engine/index.html'),
          tasks: r('src/tasks/index.html'),
          // The LAN remote's page, served over HTTP by main, never loaded in a window (5.5).
          'remote-web': r('src/remote-web/index.html'),
          // The Milkdrop frame, served by main over nusic-viz:// only (ADR-477).
          viz: r('src/viz/index.html'),
          // The classic-skin frame (Webamp), served over nusic-viz://skin only (ADR-495).
          skin: r('src/skin/index.html'),
        },
      },
    },
  },
}));
