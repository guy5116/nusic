import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

const r = (p: string): string => resolve(import.meta.dirname, p);

// A fixed nonce lets Vite's dev server inject <style> tags under the strict CSP.
// Dev builds only: packaged builds serve extracted CSS files and never carry a nonce (ADR-019).
export const DEV_STYLE_NONCE = 'nusic-dev-only';

export default defineConfig(({ command }) => ({
  main: {
    define: { __NUSIC_FLAVOR__: JSON.stringify(process.env.NUSIC_FLAVOR ?? 'dev') },
    build: {
      rolldownOptions: {
        input: {
          index: r('src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    // Sandboxed preloads must be single CommonJS files with no shared chunks.
    build: {
      isolatedEntries: true,
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          ui: r('src/preload/ui.ts'),
          engine: r('src/preload/engine.ts'),
          tasks: r('src/preload/tasks.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: r('src'),
    ...(command === 'serve' ? { html: { cspNonce: DEV_STYLE_NONCE } } : {}),
    build: {
      modulePreload: false,
      rolldownOptions: {
        input: {
          ui: r('src/renderer/index.html'),
          engine: r('src/engine/index.html'),
          tasks: r('src/tasks/index.html'),
        },
      },
    },
  },
}));
