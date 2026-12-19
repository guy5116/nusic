// Cover store (phase-1 §1.2, ADR-015, ADR-056): originals by content hash in userData/covers,
// thumbnails made once by the tasks window and served as nusic-media://art/<hash>/<size>.
// Main never decodes an image: it checks sizes, magic bytes and hashes, and moves files.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  ART_SIZES,
  COVER_MAX_BYTES,
  CoverHashSchema,
  imageMime,
  type ArtSize,
  type CoverResult,
} from '../../shared/covers';
import type { CoverImage } from '../../shared/scanner-protocol';
import type { MediaTarget } from '../security/media-protocol';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('covers');

export interface CoversDeps {
  sqlite: Database.Database;
  /** userData/covers */
  dir: string;
  /**
   * Has the tasks window make thumbnails. Resolves with its validated result, or with `crashed`
   * or `timeout`; rejects only when the tasks window could not be started (the cover stays
   * pending and is tried again on the next kick).
   */
  decode: (hash: string, bytes: Uint8Array) => Promise<CoverResult>;
  /** Thumbnails became available. */
  onChanged: () => void;
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const ART_ID = /^([0-9a-f]{64})\/(64|256|1024)$/;

/**
 * A stored cover's file in `dir` (`suffix` names a thumbnail: `.64.webp`), or null when `hash`
 * isn't a SHA-256. Hashes come from the database, which may be from elsewhere (ADR-570): this
 * keeps every file a row names inside the covers folder.
 */
export function coverFile(dir: string, hash: string, suffix = ''): string | null {
  return CoverHashSchema.safeParse(hash).success ? join(dir, hash + suffix) : null;
}
const thumbFile = (dir: string, hash: string, size: ArtSize): string | null =>
  coverFile(dir, hash, `.${String(size)}.webp`);

function prepare(db: Database.Database) {
  const p = (sql: string): Database.Statement => db.prepare(sql);
  return {
    exists: p('SELECT 1 FROM covers WHERE hash = ?').pluck(),
    insert: p(`INSERT INTO covers (hash, mime, bytes) VALUES (?, ?, ?)
      ON CONFLICT(hash) DO NOTHING`),
    next: p(`SELECT hash FROM covers WHERE state = 'pending' ORDER BY rowid LIMIT 1`).pluck(),
    ready: p(`UPDATE covers SET state = 'ready', width = ?, height = ? WHERE hash = ?`),
    failed: p(`UPDATE covers SET state = 'failed' WHERE hash = ?`),
    prune: p(`DELETE FROM covers
      WHERE hash NOT IN (SELECT cover_hash FROM tracks WHERE cover_hash IS NOT NULL)
      AND hash NOT IN (SELECT cover_hash FROM albums WHERE cover_hash IS NOT NULL)
      RETURNING hash`).pluck(),
    counts: p('SELECT state, count(*) AS n FROM covers GROUP BY state'),
    hashes: p('SELECT hash FROM covers').pluck(),
  };
}

export class Covers {
  private readonly s: ReturnType<typeof prepare>;
  private draining = false;

  constructor(private readonly deps: CoversDeps) {
    this.s = prepare(deps.sqlite);
  }

  /** Every stored hash, so the scanner does not send their bytes again. */
  hashes(): string[] {
    return this.s.hashes.all() as string[];
  }

  /**
   * Keeps the scanner's original bytes, untouched, under their SHA-256. Anything over the size
   * limit, not an accepted image type or not matching its hash is refused (the track then has
   * no cover). New covers are queued for thumbnails.
   */
  async store(images: readonly CoverImage[]): Promise<void> {
    let added = false;
    for (const { hash, bytes } of images) {
      const mime = imageMime(bytes);
      if (bytes.byteLength > COVER_MAX_BYTES || mime === null || sha256(bytes) !== hash) {
        log.warn('refused a cover from the scanner');
        continue;
      }
      if (this.s.exists.get(hash) !== undefined) continue;
      await mkdir(this.deps.dir, { recursive: true });
      await writeFileAtomic(join(this.deps.dir, hash), bytes); // its SHA-256, checked above
      this.s.insert.run(hash, mime, bytes.byteLength);
      added = true;
    }
    if (added) this.kick();
  }

  /** Deletes covers no track or album uses any more, with their files. */
  async prune(): Promise<void> {
    for (const hash of this.s.prune.all() as string[]) {
      // A row naming anything but a hash names no file of the store's.
      const files = [
        coverFile(this.deps.dir, hash),
        ...ART_SIZES.map((s) => thumbFile(this.deps.dir, hash, s)),
      ].filter((f) => f !== null);
      await Promise.all(files.map((f) => rm(f, { force: true })));
    }
  }

  /** `nusic-media://art/<hash>/<size>`: a thumbnail file (404 until it exists). */
  resolve(id: string): MediaTarget | null {
    const m = ART_ID.exec(id);
    if (!m?.[1] || !m[2]) return null;
    return { path: join(this.deps.dir, `${m[1]}.${m[2]}.webp`), root: this.deps.dir };
  }

  counts(): { ready: number; pending: number; failed: number } {
    const c = { ready: 0, pending: 0, failed: 0 };
    for (const r of this.s.counts.all() as { state: keyof typeof c; n: number }[]) c[r.state] = r.n;
    return c;
  }

  /** Makes thumbnails for pending covers, one at a time. */
  kick(): void {
    if (!this.draining) void this.drain();
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      for (let hash = this.nextPending(); hash; hash = this.nextPending()) {
        if (!(await this.thumbnail(hash))) break;
      }
    } catch (e) {
      log.error('cover thumbnails stopped', e);
    } finally {
      this.draining = false;
    }
  }

  private nextPending(): string | undefined {
    return this.s.next.get() as string | undefined;
  }

  /** One cover's thumbnails; false when the tasks window could not be started. */
  private async thumbnail(hash: string): Promise<boolean> {
    const original = coverFile(this.deps.dir, hash);
    if (original === null) return this.fail(hash, 'not a hash');
    let bytes: Uint8Array;
    try {
      bytes = await readFile(original);
    } catch {
      return this.fail(hash, 'missing');
    }
    if (bytes.byteLength > COVER_MAX_BYTES) return this.fail(hash, 'too_large');
    let result: CoverResult;
    try {
      result = await this.deps.decode(hash, bytes);
    } catch (e) {
      log.warn('tasks window unavailable; covers wait', e);
      return false;
    }
    if (result.hash !== hash) return this.fail(hash, 'mismatch');
    if (!result.ok) return this.fail(hash, result.reason);
    // The tasks window answered for this hash, so it is one (CoverResultSchema).
    const files = result.thumbs.map((t) => ({
      file: join(this.deps.dir, `${hash}.${String(t.size)}.webp`),
      bytes: t.bytes,
    }));
    for (const f of files) await writeFileAtomic(f.file, f.bytes);
    if (this.s.ready.run(result.width, result.height, hash).changes > 0) this.deps.onChanged();
    else await Promise.all(files.map((f) => rm(f.file, { force: true }))); // pruned meanwhile
    return true;
  }

  /** A failed cover shows the placeholder and is never tried again. */
  private fail(hash: string, reason: string): true {
    log.info(`cover ${hash.slice(0, 12)} failed: ${reason}`);
    this.s.failed.run(hash);
    return true;
  }
}
