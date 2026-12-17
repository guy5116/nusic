// The library manifest (phase-5 §5.4's `[auto]` criterion, ADR-348): exported from one library,
// rebuilt in another against the fake yt-dlp, it recreates the tracks and the playlists. The file
// is zod-checked and capped, holds no audio and no path, and a rebuild waits for a preview.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setupDownloads, waitFor } from '../../../tests/fixtures/downloads';
import type { EventPayload } from '../../shared/ipc/contract';
import { MANIFEST_FORMAT, MANIFEST_MAX_BYTES, ManifestSchema } from '../../shared/portability';
import { dispatch } from '../commands/dispatcher';
import { PlaylistRepo } from '../library/playlists';
import { buildManifest, createManifests, readManifest, type Manifests } from './manifest';

const SONG = 'https://archive.org/details/nusic-song';
const MAPLE = 'https://archive.org/details/nusic-maple';

const command = async (id: string, args: unknown = {}): Promise<void> => {
  const r = await dispatch(id, args, 'menu');
  if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
};

/** A library with the downloads service, the fake yt-dlp and a manifest service. */
function library(file: string) {
  const hook: { manifests?: Manifests } = {};
  const d = setupDownloads({
    sourced: (kind, sourceId, trackId) => {
      hook.manifests?.filled(kind, sourceId, trackId);
    },
  });
  const repo = new PlaylistRepo(d.sqlite);
  const notices: EventPayload<'app.notice'>[] = [];
  const manifests = createManifests({
    sqlite: d.sqlite,
    saveFile: () => Promise.resolve(file),
    pickFile: () => Promise.resolve(file),
    createPlaylist: (name) => repo.create(name),
    queue: (urls) => d.service.queueMatched(urls),
    notify: (n) => notices.push(n),
    changed: () => undefined,
    playlistsChanged: () => undefined,
    now: () => Date.UTC(2026, 11, 17),
  });
  hook.manifests = manifests;
  /** Downloads `urls` and gives the tracks real titles, as tagging would. */
  const download = async (urls: string[]): Promise<number[]> => {
    for (const url of urls) await command('downloads.start', { url });
    await d.settle();
    expect(d.jobs().map((j) => j.status)).toEqual(urls.map(() => 'done'));
    const ids = urls.map(
      (url) =>
        d.sqlite
          .prepare('SELECT track_id FROM track_sources WHERE url = ?')
          .pluck()
          .get(url) as number,
    );
    return ids;
  };
  const playlist = (name: string) => {
    const id = d.sqlite.prepare('SELECT id FROM playlists WHERE name = ?').pluck().get(name) as
      number | undefined;
    return id === undefined ? null : repo.get(id);
  };
  return { d, repo, notices, manifests, download, playlist };
}

describe('library manifest', () => {
  it('exported, then rebuilt elsewhere, recreates the tracks and the playlists', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-manifest-')), 'manifest.json');

    // The first library: two downloads, titled, in a playlist, and a song only on disk.
    const a = library(file);
    const [song, maple] = await a.download([SONG, MAPLE]);
    if (song === undefined || maple === undefined) throw new Error('no tracks');
    a.d.sqlite.prepare("UPDATE tracks SET title = 'Song of Tests' WHERE id = ?").run(song);
    a.d.sqlite.prepare("UPDATE tracks SET title = 'Maple Leaf Rag' WHERE id = ?").run(maple);
    const local = Number(
      a.d.sqlite
        .prepare(
          `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key)
           VALUES (1, 'mine.flac', 1, 1, 'Mine', 'mine')`,
        )
        .run().lastInsertRowid,
    );
    a.repo.create('Road Trip', [maple, local, song]);
    a.repo.create('Only mine', [local]);
    await command('manifest.export');

    const text = readFileSync(file, 'utf8');
    const manifest = ManifestSchema.parse(JSON.parse(text));
    expect(manifest.format).toBe(MANIFEST_FORMAT);
    expect(manifest.tracks.map((t) => [t.title, t.sources.map((s) => s.url)]).sort()).toEqual([
      ['Maple Leaf Rag', [MAPLE]],
      ['Song of Tests', [SONG]],
    ]);
    // Only what can be downloaded again; never a path or a byte of audio.
    expect(manifest.playlists).toEqual([{ name: 'Road Trip', tracks: [maple, song] }]);
    expect(text).not.toContain(a.d.root);
    expect(text).not.toContain('mine.flac');
    expect(a.notices).toContainEqual(
      expect.objectContaining({ messageKey: 'notice.manifest.exported', params: { count: 2 } }),
    );

    // The second library has one of the songs already.
    const b = library(file);
    const [owned] = await b.download([MAPLE]);
    await command('manifest.open');
    const preview = b.manifests.state();
    expect(preview).toMatchObject({
      file: 'manifest.json',
      tracks: 2,
      owned: 1,
      toDownload: 1,
      playlists: 1,
      hosts: ['archive.org'],
    });
    // Nothing happens before the preview is confirmed.
    expect(b.playlist('Road Trip')).toBeNull();
    expect(b.d.jobs()).toHaveLength(1);
    expect(await dispatch('manifest.rebuild', { token: 'f'.repeat(32) }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'MANIFEST_GONE' },
    });

    await command('manifest.rebuild', { token: preview?.token });
    expect(b.manifests.state()).toBeNull();
    // The playlist is there at once: the owned song, and a ghost waiting for its download.
    const before = b.playlist('Road Trip');
    expect(before?.trackIds).toEqual([owned, null]);
    expect(before?.ghosts[1]).toMatchObject({ title: 'Song of Tests' });

    await b.d.settle();
    expect(b.d.jobs().map((j) => [j.url, j.status])).toEqual([
      [MAPLE, 'done'],
      [SONG, 'done'],
    ]);
    const downloaded = b.d.sqlite
      .prepare("SELECT track_id FROM track_sources WHERE source_id = 'nusicSong01'")
      .pluck()
      .get() as number;
    await waitFor(() => {
      expect(b.playlist('Road Trip')?.trackIds).toEqual([owned, downloaded]);
    });
    expect(b.notices).toContainEqual(
      expect.objectContaining({
        messageKey: 'notice.manifest.rebuilt',
        params: { queued: 1, playlists: 1 },
      }),
    );
  });

  it('builds an empty manifest for a library with no downloads', () => {
    const { d } = library(join(tmpdir(), 'unused.json'));
    expect(buildManifest(d.sqlite, 1)).toEqual({
      format: MANIFEST_FORMAT,
      version: 1,
      exportedAt: 1,
      tracks: [],
      playlists: [],
    });
  });
});

describe('readManifest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-manifest-read-'));
  const write = (name: string, value: unknown): string => {
    const path = join(dir, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
  const good = {
    format: MANIFEST_FORMAT,
    version: 1,
    exportedAt: 1,
    tracks: [
      {
        id: 1,
        sources: [{ kind: 'other', id: 'x', url: SONG }],
        title: 'T',
        artists: [],
        album: null,
        albumArtist: null,
        trackNo: null,
        discNo: null,
        year: null,
        genres: [],
        durationMs: null,
        isrc: null,
      },
    ],
    playlists: [{ name: 'P', tracks: [1] }],
  };

  it('reads a good one', async () => {
    expect(await readManifest(write('good.json', good))).toMatchObject({ ok: true });
  });

  it.each([
    ['not JSON', 'ID3\u0004\u0000 audio bytes'],
    ['another format', { ...good, format: 'other' }],
    ['a newer version', { ...good, version: 2 }],
    [
      'a local file as a source',
      {
        ...good,
        tracks: [
          { ...good.tracks[0], sources: [{ kind: 'x', id: 'x', url: 'file:///etc/passwd' }] },
        ],
      },
    ],
    [
      'a script as a source',
      {
        ...good,
        tracks: [
          { ...good.tracks[0], sources: [{ kind: 'x', id: 'x', url: 'javascript:alert(1)' }] },
        ],
      },
    ],
    ['a track with no source', { ...good, tracks: [{ ...good.tracks[0], sources: [] }] }],
  ])('refuses %s', async (_, value) => {
    expect(await readManifest(write('bad.json', value))).toMatchObject({
      ok: false,
      error: { code: 'MANIFEST_INVALID' },
    });
  });

  it('refuses a file past the size cap without reading it', async () => {
    const path = write('big.json', '');
    writeFileSync(path, Buffer.alloc(MANIFEST_MAX_BYTES + 1, 0x20));
    expect(await readManifest(path)).toMatchObject({
      ok: false,
      error: { code: 'MANIFEST_TOO_LARGE' },
    });
  });
});
