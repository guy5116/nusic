// Files and folders dropped on the window (phase-5 §5.3, ADR-334). The UI preload turns the
// dropped files into paths and sends them here, so the page never sees one. A compromised page
// could still send any path itself, so nothing is read or added until the user agrees in a
// native dialog, and paths that could reach the network or disguise themselves are not even
// looked at.
// Folders, and the folders of dropped songs, become watched library folders; the first playlist
// file is read into a draft. Links dropped as text go to the import sheet instead (ADR-131).
import { stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute } from 'node:path';
import { t } from '../shared/i18n';
import type { EventPayload } from '../shared/ipc/contract';
import { IMPORT_EXTENSIONS } from '../shared/playlist-import';
import { ok, type Result } from '../shared/result';
import { isAudioName } from '../shared/scanner-protocol';
import { isInside } from './util/paths';

export interface DropPlan {
  folders: string[];
  playlist: string | null;
  /** Neither a folder, a song nor a playlist file; or a second playlist file. */
  skipped: number;
}

/**
 * A UNC path (`\\host\share`) would have Windows connect to a host the page named before the
 * user agrees; control and bidi characters could make the dialog show a different path.
 */
const UNSAFE_PATH = /^[\\/]{2}|[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

const isPlaylist = (path: string): boolean =>
  (IMPORT_EXTENSIONS as readonly string[]).includes(extname(path).slice(1).toLowerCase());

/** What a drop would do. Folders are listed once, outermost first. */
export async function planDrop(paths: readonly string[]): Promise<DropPlan> {
  const folders: string[] = [];
  let playlist: string | null = null;
  let skipped = 0;
  for (const p of paths) {
    const s = isAbsolute(p) && !UNSAFE_PATH.test(p) ? await stat(p).catch(() => null) : null;
    if (s?.isDirectory()) folders.push(p);
    else if (s?.isFile() && playlist === null && isPlaylist(p)) playlist = p;
    else if (s?.isFile() && isAudioName(p)) folders.push(dirname(p));
    else skipped++;
  }
  const outer = [...new Set(folders)]
    .sort((a, b) => a.length - b.length)
    .filter((f, i, all) => !all.slice(0, i).some((o) => isInside(f, o)));
  return { folders: outer, playlist, skipped };
}

export interface DropDeps {
  /** Native, Cancel by default (security.md §7). */
  confirm(q: { message: string; detail: string; yes: string }): Promise<boolean>;
  addFolder(path: string): Promise<Result<object>>;
  readPlaylist(path: string): Promise<Result<object>>;
  /** `~` for the home folder. */
  displayPath(path: string): string;
  notify(n: EventPayload<'app.notice'>): void;
}

export async function handleDrop(
  paths: readonly string[],
  deps: DropDeps,
): Promise<Result<Record<string, never>>> {
  const plan = await planDrop(paths);
  if (plan.folders.length === 0 && plan.playlist === null) {
    deps.notify({ level: 'info', messageKey: 'notice.drop.nothing' });
    return ok({});
  }
  const lines = [
    ...plan.folders.map((f) => t('dialog.drop.folder', { path: deps.displayPath(f) })),
    ...(plan.playlist === null
      ? []
      : [t('dialog.drop.playlist', { path: deps.displayPath(plan.playlist) })]),
    ...(plan.skipped > 0 ? [t('dialog.drop.skipped', { count: plan.skipped })] : []),
  ];
  const yes = await deps.confirm({
    message: t('dialog.drop.title'),
    detail: lines.join('\n'),
    yes: t('dialog.drop.yes'),
  });
  if (!yes) return ok({});
  for (const f of plan.folders) {
    const r = await deps.addFolder(f);
    if (!r.ok) deps.notify({ level: 'error', messageKey: r.error.messageKey });
  }
  // The import sheet's reader says itself why a file couldn't be read.
  if (plan.playlist !== null) await deps.readPlaylist(plan.playlist);
  return ok({});
}
