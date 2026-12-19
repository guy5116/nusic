// Library roots (phase-1 §1.1): folders may not overlap or nest, compared by realpath.
// Removing a root keeps its row (removed_at) and its tracks as missing, so stats survive.
import { realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type Database from 'better-sqlite3';
import { err, ok, type Result } from '../../shared/result';
import { isInside } from '../util/paths';
import type { MediaTarget } from '../security/media-protocol';

export type RootMode = 'managed' | 'watched';
export interface Root {
  id: number;
  path: string;
  mode: RootMode | 'portable';
}

const same = (a: string, b: string): boolean => relative(a, b) === '';

export class Roots {
  constructor(private readonly db: Database.Database) {}

  active(): Root[] {
    return this.db
      .prepare('SELECT id, path, mode FROM library_roots WHERE removed_at IS NULL ORDER BY id')
      .all() as Root[];
  }

  get(id: number): Root | undefined {
    return this.db
      .prepare('SELECT id, path, mode FROM library_roots WHERE id = ? AND removed_at IS NULL')
      .get(id) as Root | undefined;
  }

  /** Adds (or brings back) a folder. Refuses folders inside, around or equal to another root. */
  async add(path: string, mode: RootMode, now: number): Promise<Result<Root>> {
    let real: string;
    try {
      real = await realpath(path);
      if (!(await stat(real)).isDirectory())
        return err('ROOT_NOT_FOLDER', 'error.library.notFolder');
    } catch {
      return err('ROOT_UNREADABLE', 'error.library.unreadable');
    }
    for (const r of this.active()) {
      const other = await realpath(r.path).catch(() => r.path); // an unplugged root still counts
      if (same(real, other)) return err('ROOT_EXISTS', 'error.library.exists');
      if (isInside(real, other) || isInside(other, real))
        return err('ROOT_OVERLAP', 'error.library.overlap');
    }
    const revived = this.db
      .prepare('UPDATE library_roots SET removed_at = NULL, mode = ? WHERE path = ? RETURNING id')
      .get(mode, real) as { id: number } | undefined;
    const id =
      revived?.id ??
      Number(
        this.db
          .prepare('INSERT INTO library_roots (path, mode, added_at) VALUES (?, ?, ?)')
          .run(real, mode, now).lastInsertRowid,
      );
    return ok({ id, path: real, mode });
  }

  /** Hides the root; the caller marks its tracks missing (LibraryRepo.retireRoot). */
  remove(id: number, now: number): boolean {
    return (
      this.db
        .prepare('UPDATE library_roots SET removed_at = ? WHERE id = ? AND removed_at IS NULL')
        .run(now, id).changes > 0
    );
  }

  /** Prepared once: every track analyzed and every song played resolves through it. */
  private trackQuery: Database.Statement | undefined;

  /** `nusic-media://track/<id>`: the file and the active root it must stay inside. */
  resolveTrack(id: string): MediaTarget | null {
    if (!/^\d{1,15}$/.test(id)) return null;
    this.trackQuery ??= this.db.prepare(
      `SELECT r.path AS root, t.rel_path AS rel FROM tracks t
       JOIN library_roots r ON r.id = t.root_id
       WHERE t.id = ? AND r.removed_at IS NULL`,
    );
    const row = this.trackQuery.get(Number(id)) as { root: string; rel: string } | undefined;
    return row ? { path: join(row.root, ...row.rel.split('/')), root: row.root } : null;
  }
}
