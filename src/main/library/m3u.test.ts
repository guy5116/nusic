import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportFileName, m3u8 } from './m3u';
import type { ExportRow } from './playlists';

const row = (root: string | null, relPath: string | null, extra: Partial<ExportRow> = {}) => ({
  root,
  relPath,
  title: 'Song',
  artist: 'Band',
  album: 'Album',
  durationMs: 61_400,
  ...extra,
});

describe('m3u8', () => {
  it('writes extended M3U with paths relative to the playlist file', () => {
    const out = m3u8(
      'Road trip',
      [
        row('/home/u/Music', 'Band/Album/01 - Song.mp3'),
        row('/home/u/Music', 'Other/x.flac', { durationMs: null, artist: '' }),
      ],
      '/home/u/Music/Playlists',
      path.posix,
    );
    expect(out.text).toBe(
      [
        '#EXTM3U',
        '#PLAYLIST:Road trip',
        '#EXTINF:61,Band - Song',
        '../Band/Album/01 - Song.mp3',
        '#EXTINF:-1,Song',
        '../Other/x.flac',
        '',
      ].join('\n'),
    );
    expect(out).toMatchObject({ written: 2, skipped: 0 });
  });

  it('never lets metadata or a file name start a line of its own', () => {
    const out = m3u8(
      'Evil\n/etc/passwd',
      [
        row('/m', 'a.mp3', { title: 'x\r\n/etc/shadow', artist: 'y\u0085z' }),
        row('/m', 'line\nbreak.mp3'),
        row('/m', '#1 Hit.mp3'),
        row(null, null),
      ],
      '/m',
      path.posix,
    );
    const lines = out.text.trimEnd().split('\n');
    expect(lines).toEqual([
      '#EXTM3U',
      '#PLAYLIST:Evil /etc/passwd',
      '#EXTINF:61,y z - x /etc/shadow',
      'a.mp3',
      '#EXTINF:61,Band - Song',
      './#1 Hit.mp3',
    ]);
    expect(out).toMatchObject({ written: 2, skipped: 2 });
  });

  it('uses / on Windows, and an absolute path for another drive', () => {
    const out = m3u8(
      'W',
      [row('C:\\Music', 'A/b.mp3'), row('D:\\Other', 'c.mp3')],
      'C:\\Music\\Lists',
      path.win32,
    );
    expect(out.text.split('\n').filter((l) => !l.startsWith('#') && l !== '')).toEqual([
      '../A/b.mp3',
      'D:/Other/c.mp3',
    ]);
  });
});

describe('exportFileName', () => {
  it('makes one safe path component', () => {
    expect(exportFileName('Road trip')).toBe('Road trip.m3u8');
    expect(exportFileName('a/b\\c:d*?"<>|')).toBe('a_b_c_d______.m3u8');
    expect(exportFileName('..')).toBe('playlist.m3u8');
    expect(exportFileName('  ')).toBe('playlist.m3u8');
    expect(exportFileName('CON')).toBe('CON_.m3u8');
    expect(exportFileName('LPT²')).toBe('LPT²_.m3u8');
    expect(exportFileName('Trailing. ')).toBe('Trailing.m3u8');
    // 120 code points: an emoji at the cut stays whole.
    expect(exportFileName(`${'a'.repeat(119)}😀😀`)).toBe(`${'a'.repeat(119)}😀.m3u8`);
  });
});
