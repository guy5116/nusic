import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../shared/ipc/contract';
import { err, ok } from '../shared/result';
import { handleDrop, planDrop } from './drops';

function tree() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-drops-')));
  const albums = join(dir, 'Albums');
  const inner = join(albums, 'One');
  const loose = join(dir, 'Loose');
  mkdirSync(inner, { recursive: true });
  mkdirSync(loose);
  for (const f of [join(loose, 'a.flac'), join(loose, 'b.MP3'), join(dir, 'x.m3u8')])
    writeFileSync(f, '');
  writeFileSync(join(dir, 'y.csv'), '');
  writeFileSync(join(dir, 'notes.pdf'), '');
  return { dir, albums, inner, loose };
}

describe('planDrop', () => {
  it('adds folders and the folders of songs, outermost once, and the first playlist file', async () => {
    const { dir, albums, inner, loose } = tree();
    const plan = await planDrop([
      inner,
      albums,
      join(loose, 'a.flac'),
      join(loose, 'b.MP3'),
      join(dir, 'x.m3u8'),
      join(dir, 'y.csv'), // a second playlist file
      join(dir, 'notes.pdf'),
      join(dir, 'gone.mp3'),
      'relative/song.mp3',
      '',
    ]);
    expect(plan).toEqual({ folders: [loose, albums], playlist: join(dir, 'x.m3u8'), skipped: 5 });
  });

  it('never looks at a UNC path, or one with a control or bidi character', async () => {
    const { dir } = tree();
    const sneaky = join(dir, 'evil\u202eoc.m3u');
    mkdirSync(sneaky);
    const plan = await planDrop(['\\\\host\\share\\music', '//host/share/music', sneaky]);
    expect(plan).toEqual({ folders: [], playlist: null, skipped: 3 });
  });
});

describe('handleDrop', () => {
  const run = async (paths: string[], answer: boolean) => {
    const seen = {
      asked: [] as string[],
      added: [] as string[],
      read: [] as string[],
      notices: [] as EventPayload<'app.notice'>[],
    };
    await handleDrop(paths, {
      confirm: (q) => {
        seen.asked.push(q.detail);
        return Promise.resolve(answer);
      },
      addFolder: (p) => {
        seen.added.push(p);
        return Promise.resolve(
          p.endsWith('One') ? err('ROOT_OVERLAP', 'error.library.overlap') : ok({}),
        );
      },
      readPlaylist: (p) => {
        seen.read.push(p);
        return Promise.resolve(ok({}));
      },
      displayPath: (p) => p,
      notify: (n) => seen.notices.push(n),
    });
    return seen;
  };

  it('asks natively first, and does nothing when the answer is no', async () => {
    const { dir, loose } = tree();
    const no = await run([loose, join(dir, 'x.m3u8'), join(dir, 'notes.pdf')], false);
    expect(no.asked).toEqual([
      [
        `Add the folder ${loose} to your library`,
        `Import the playlist file ${join(dir, 'x.m3u8')}`,
        'Leave out 1 other item',
      ].join('\n'),
    ]);
    expect([no.added, no.read]).toEqual([[], []]);
    const yes = await run([loose, join(dir, 'x.m3u8')], true);
    expect([yes.added, yes.read]).toEqual([[loose], [join(dir, 'x.m3u8')]]);
  });

  it('says why a folder was not added, and when there was nothing to add', async () => {
    const { dir, inner } = tree();
    expect((await run([inner], true)).notices).toEqual([
      { level: 'error', messageKey: 'error.library.overlap' },
    ]);
    const nothing = await run([join(dir, 'notes.pdf')], true);
    expect(nothing.asked).toEqual([]);
    expect(nothing.notices).toEqual([{ level: 'info', messageKey: 'notice.drop.nothing' }]);
  });
});
