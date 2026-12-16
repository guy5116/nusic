// Puts the fake yt-dlp (./yt-dlp, ADR-100) where a test needs it: a plain folder for unit tests,
// or a managed install in an app's userData for E2E, pinned and verified exactly like a real one.
import { chmodSync, copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { activate, writePin } from '../../../src/main/tools/layout';
import { createManifest } from '../../../src/main/tools/tree';

const here = import.meta.dirname;
/** What the fake "downloads": a generated tone with its own tags and cover (testing.md §5). */
export const FAKE_AUDIO = join(here, '../generated/audio/sine-vbr-xing.mp3');
export const FAKE_VERSION = '2026.12.12';

/** Copies the fake, its scenarios and the audio into `dir`; returns the executable's path. */
export function fakeTree(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'yt-dlp');
  copyFileSync(join(here, 'yt-dlp'), exe);
  chmodSync(exe, 0o755);
  cpSync(join(here, 'scenarios'), join(dir, 'scenarios'), { recursive: true });
  copyFileSync(FAKE_AUDIO, join(dir, 'audio.mp3'));
  return exe;
}

/** Installs the fake as the managed yt-dlp of the app whose userData this is. */
export async function installFakeYtdlp(userData: string): Promise<void> {
  const toolsDir = join(userData, 'tools');
  const root = join(toolsDir, 'yt-dlp', FAKE_VERSION);
  fakeTree(root);
  const files = await createManifest(root);
  await writePin(toolsDir, 'yt-dlp', FAKE_VERSION, {
    schemaVersion: 1,
    executables: { 'yt-dlp': 'yt-dlp' },
    files,
  });
  const r = await activate(toolsDir, 'yt-dlp', FAKE_VERSION);
  if (!r.ok) throw new Error(`could not activate the fake yt-dlp: ${r.error.code}`);
}
