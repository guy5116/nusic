// The now-playing file (phase-5 §5.6, ADR-364): now-playing.json and cover.jpg in the one folder
// the user chose, for OBS overlays, status bars and widgets. Each is written to a temp file
// beside it and renamed over the old one, so a reader never sees half a file, and a link planted
// under either name is replaced, never followed. Nothing is written anywhere else: the names are
// fixed, and a folder that no longer resolves to the real path recorded when it was chosen (it
// was replaced by a link to somewhere else, say) is refused. Nusic never runs anything here.
import { realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  NOW_PLAYING_COVER,
  NOW_PLAYING_JSON,
  NowPlayingFileSchema,
  type NowPlayingFile,
} from '../../shared/integrations';
import { writeFileAtomic } from '../util/atomic';

/** `moved`: the folder now resolves elsewhere; `unwritable`: a write failed (read-only, gone, full). */
export type FolderProblem = 'moved' | 'unwritable';

export interface NowPlayingDeps {
  /** The chosen folder's real path, as recorded when it was chosen; null: none. */
  folder(): string | null;
  /** This cover as a JPEG, or null when there is none to give. */
  jpeg(hash: string): Promise<Uint8Array | null>;
  /** Told once per problem, until a write succeeds again. */
  problem(p: FolderProblem): void;
  log: { warn(msg: string, e?: unknown): void };
}

export type NowPlayingContent = Omit<NowPlayingFile, 'cover'>;

/** Nothing plays (nothing loaded, the file turned off, or Nusic quit). */
export const stopped = (updatedAt: number): NowPlayingContent => ({
  version: 1,
  state: 'stopped',
  title: null,
  artist: null,
  album: null,
  duration: 0,
  position: 0,
  updatedAt,
});

/** Readable by the programs it is for (an overlay, a status bar). */
const MODE = 0o644;
const text = (f: NowPlayingFile): string => `${JSON.stringify(f, null, 2)}\n`;

export type NowPlayingWriter = ReturnType<typeof nowPlayingWriter>;

export function nowPlayingWriter(deps: NowPlayingDeps) {
  let pending: { content: NowPlayingContent; art: string | null } | null = null;
  let running: Promise<void> | null = null;
  /** The cover asked for last in this folder, and whether cover.jpg is it. */
  let cover: { folder: string; art: string | null; written: boolean } | null = null;
  let reported: FolderProblem | null = null;
  let lastState: NowPlayingFile['state'] | null = null;

  async function writeOne(content: NowPlayingContent, art: string | null): Promise<void> {
    const folder = deps.folder();
    if (folder === null) return;
    const real = await realpath(folder).catch(() => null);
    if (real !== folder) {
      if (reported !== 'moved') deps.problem('moved');
      reported = 'moved';
      cover = null;
      return;
    }
    try {
      if (cover?.folder !== folder || cover.art !== art) {
        const jpeg = art ? await deps.jpeg(art).catch(() => null) : null;
        const path = join(folder, NOW_PLAYING_COVER);
        if (jpeg) await writeFileAtomic(path, jpeg, MODE);
        else await rm(path, { force: true }); // a link is removed, not its target
        cover = { folder, art, written: jpeg !== null };
      }
      await writeFileAtomic(
        join(folder, NOW_PLAYING_JSON),
        text({ ...content, cover: cover.written }),
        MODE,
      );
      lastState = content.state;
      reported = null;
    } catch (e) {
      cover = null;
      deps.log.warn('now-playing file write failed', (e as NodeJS.ErrnoException).code ?? e);
      if (reported !== 'unwritable') deps.problem('unwritable');
      reported = 'unwritable';
    }
  }

  async function drain(): Promise<void> {
    while (pending) {
      const { content, art } = pending;
      pending = null;
      await writeOne(content, art);
    }
    running = null;
  }

  return {
    /** Writes this, after any write in progress; only the latest of several waiting is written. */
    write(content: NowPlayingContent, art: string | null): void {
      // Readers rely on the schema: a NaN position (JSON null) is never written.
      if (!NowPlayingFileSchema.safeParse({ ...content, cover: false }).success) {
        deps.log.warn('now-playing content off its schema, not written');
        return;
      }
      pending = { content, art };
      running ??= drain();
    },
    flushed: (): Promise<void> => running ?? Promise.resolve(),
    /** The folder changed: the next write starts over (cover.jpg included). */
    reset(): void {
      cover = null;
      reported = null;
      lastState = null;
    },
    /**
     * At quit: says nothing plays, synchronously, so a status bar doesn't keep showing the last
     * song. Best effort; a failure leaves the last state.
     */
    stoppedSync(now: number): void {
      const folder = deps.folder();
      if (folder === null || lastState === null || lastState === 'stopped') return;
      const path = join(folder, NOW_PLAYING_JSON);
      const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        if (realpathSync.native(folder) !== folder) return;
        writeFileSync(tmp, text({ ...stopped(now), cover: false }), { flag: 'wx', mode: MODE });
        renameSync(tmp, path);
      } catch {
        // the folder went read-only or away; nothing more to do at quit
        rmSync(tmp, { force: true });
      }
    },
  };
}
