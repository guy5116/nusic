// Shared launcher for E2E tests and `npm run shot`.
// NUSIC_E2E_TARGET=packaged runs the packaged e2e flavor; otherwise the unpackaged build in out/.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { APP_NAME, APP_SLUG } from '../../src/shared/constants';

const repo = join(import.meta.dirname, '../..');

export interface LaunchOptions {
  userData?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Start a new profile at first-run onboarding (7.6); other tests start past it. */
  onboarding?: boolean;
}

export async function launch(opts: LaunchOptions = {}): Promise<ElectronApplication> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  // A new profile starts at onboarding, which covers the app (ADR-511): tests that are about
  // something else begin as a profile that has been through it.
  const settings = join(userData, 'settings.json');
  mkdirSync(userData, { recursive: true });
  if (opts.onboarding !== true && !existsSync(settings))
    writeFileSync(
      settings,
      JSON.stringify({ schemaVersion: 1, values: { 'onboarding.step': 'done' } }),
    );
  const inherited = { ...process.env } as Record<string, string>;
  delete inherited.ELECTRON_RENDERER_URL;
  delete inherited.ELECTRON_RUN_AS_NODE;
  const env = { ...inherited, NUSIC_USER_DATA: userData, ...opts.env };
  const cmd = appCommand(opts.args ?? []);
  // The Chromium sandbox stays on in tests (platform-notes.md §CI).
  const app = await electron.launch({
    ...(cmd.packaged ? { executablePath: cmd.exe } : {}),
    args: cmd.args,
    env,
    chromiumSandbox: true,
  });
  // What the app wrote to stderr, for a window that never appears (CI logs need a login; an
  // error message doesn't): every error line, and the last few lines.
  const out = { errors: [] as string[], tail: [] as string[] };
  app.process().stderr?.on('data', (b: Buffer) => {
    for (const line of b.toString('utf8').split('\n').filter(Boolean)) {
      if (/error|exception|fatal|uncaught|^\s*\w*Error\b/i.test(line) && out.errors.length < 20)
        out.errors.push(line);
      out.tail.push(line);
    }
    out.tail.splice(0, Math.max(0, out.tail.length - 8));
  });
  stderrTails.set(app, out);
  return app;
}

const stderrTails = new WeakMap<ElectronApplication, { errors: string[]; tail: string[] }>();

/** The app's stderr error lines and last lines, for a failure message. */
export function stderrOf(app: ElectronApplication): string {
  const out = stderrTails.get(app);
  return `stderr errors: ${out?.errors.join(' | ') ?? ''}; stderr tail: ${out?.tail.join(' | ') ?? ''}`;
}

/** The executable and arguments for the build under test, for tests that spawn it themselves. */
export function appCommand(args: string[]): { exe: string; args: string[]; packaged: boolean } {
  if (process.env.NUSIC_E2E_TARGET === 'packaged') {
    const exe =
      process.platform === 'win32'
        ? join(repo, `release/e2e/win-unpacked/${APP_NAME}.exe`)
        : join(repo, `release/e2e/linux-unpacked/${APP_SLUG}`);
    return { exe, args, packaged: true };
  }
  // `npm run package` leaves a release build in out/, which ignores NUSIC_USER_DATA and would
  // write into the real profile. Refuse it.
  if (readFileSync(join(repo, 'out/main/index.js'), 'utf8').includes('FLAVOR = "release"')) {
    throw new Error('out/ holds a release build; run `npx electron-vite build` before E2E tests.');
  }
  const exe = createRequire(import.meta.url)('electron') as string;
  return { exe, args: [join(repo, 'out/main/index.js'), ...args], packaged: false };
}

/** Resolves the window whose URL matches `part` (`/renderer/`, `/engine/`, `/tasks/`). */
export async function windowByUrl(
  app: ElectronApplication,
  part: string,
  timeout = 15_000,
): Promise<Page> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = app.windows().find((w) => w.url().includes(part));
    if (found) {
      await found.waitForLoadState('domcontentloaded');
      return found;
    }
    if (Date.now() > deadline) {
      const seen = app.windows().map((w) => w.url());
      const exit = app.process().exitCode;
      throw new Error(
        `no window matching ${part}; windows: [${seen.join(', ')}]; exit code: ${String(exit)}; ` +
          `stderr errors: ${stderrTails.get(app)?.errors.join(' | ') ?? ''}; ` +
          `stderr tail: ${stderrTails.get(app)?.tail.join(' | ') ?? ''}`,
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

export const fixtureDir = join(repo, 'tests/fixtures/generated/audio');

export const uiWindow = (app: ElectronApplication): Promise<Page> => windowByUrl(app, '/renderer/');
export const engineWindow = (app: ElectronApplication): Promise<Page> =>
  windowByUrl(app, '/engine/');
