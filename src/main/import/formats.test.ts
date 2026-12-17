// The playlist file adapters (phase-3 §3.1): one generated fixture per format, the encodings
// exporters write, and hostile files (security.md threats 17 and 19). Fixtures are made up
// (tests/fixtures/playlists.ts); nothing here is anyone's real data.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  csv,
  hostilePlaylists,
  itunes,
  itunesLibrary,
  jspf,
  PLIST_DOCTYPE,
  m3u8,
  songs,
  spotifyLibrary,
  spotifyPlaylists,
  textList,
  writePlaylistFixtures,
  xspf,
} from '../../../tests/fixtures/playlists';
import { FILE_MAX_BYTES, ITEMS_MAX, type Parsed } from '../../shared/playlist-import';
import {
  decodeText,
  detectMapping,
  durationOf,
  itemsFromTable,
  parseCsv,
  parsePlaylist,
  runParseJob,
} from './formats';
import { parseXml } from './xml';

const five = songs(5);
const parse = (text: string, name = ''): Parsed => {
  const r = parsePlaylist({ text, name });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const lists = (p: Parsed) => (p.format === 'csv' ? [] : p.lists);

describe('CSV', () => {
  it.each(['exportify', 'tunemymusic', 'soundiiz', 'semicolon'] as const)(
    "finds the columns of %s's CSV from its header",
    (style) => {
      const p = parse(csv(five, style), 'list.csv');
      if (p.format !== 'csv') throw new Error('not csv');
      const mapping = detectMapping(p.table.header);
      expect(mapping).not.toBeNull();
      if (!mapping) return;
      const items = itemsFromTable(p.table, mapping);
      expect(items.map((i) => i.title)).toEqual(five.map((s) => s.title));
      expect(items.map((i) => i.artists)).toEqual(five.map((s) => [s.artist]));
      if (style === 'exportify') {
        expect(items.map((i) => i.durationMs)).toEqual(five.map((s) => s.durationMs));
        expect(items.map((i) => i.isrc)).toEqual(five.map((s) => s.isrc));
      }
      if (style === 'semicolon') {
        // "Länge" is no alias: the length is unmapped, so the user picks it on the column screen.
        expect(mapping.duration).toBeNull();
        expect(durationOf('3:05', 'Länge')).toBe(185_000);
      }
    },
  );

  it('asks for the columns when no header names a title', () => {
    const p = parse('Song,Who\nA,B\n', 'x.csv');
    if (p.format !== 'csv') throw new Error('not csv');
    expect(detectMapping(['Lied', 'Wer'])).toBeNull();
    expect(
      itemsFromTable(p.table, { title: 1, artist: 0, album: null, duration: null, isrc: null }),
    ).toMatchObject([{ title: 'B', artists: ['A'] }]);
  });

  it('leaves out rows whose title cell is empty', () => {
    const t = parseCsv('Title,Artist\n,Low Tide\n\u0007,Kite Club\nPaper Orbit,Marigold\n');
    const m = { title: 0, artist: 1, album: null, duration: null, isrc: null };
    expect(itemsFromTable(t, m).map((i) => i.title)).toEqual(['Paper Orbit']);
    expect(itemsFromTable(t, { ...m, title: 1, artist: null })).toHaveLength(3);
    expect(itemsFromTable(parseCsv('Title,Artist\n,A\n'), m)).toEqual([]);
  });

  it('reads quoted cells with delimiters, quotes and line breaks, and CRLF or CR rows', () => {
    const t = parseCsv('Title,Artist\r\n"a, ""b""\nc",d\r"x",y\n');
    expect(t.header).toEqual(['Title', 'Artist']);
    expect(t.rows).toEqual([
      ['a, "b"c', 'd'],
      ['x', 'y'],
    ]);
  });

  it('reads lengths as clock times, seconds or milliseconds', () => {
    expect(durationOf('1:02:03', 'Time')).toBe(3_723_000);
    expect(durationOf('245', 'Time')).toBe(245_000);
    expect(durationOf('245000', 'Duration (ms)')).toBe(245_000);
    expect(durationOf('245000', 'Length')).toBe(245_000);
    expect(durationOf('soon', 'Time')).toBeNull();
  });

  it('keeps formula-looking cells as plain text, never evaluated or altered', () => {
    const p = parse(hostilePlaylists.formulaCsv, 'evil.csv');
    if (p.format !== 'csv') throw new Error('not csv');
    const items = itemsFromTable(
      p.table,
      detectMapping(p.table.header) ?? {
        title: 0,
        artist: null,
        album: null,
        duration: null,
        isrc: null,
      },
    );
    expect(items[0]?.title).toBe('=HYPERLINK("http://127.0.0.1/x","click")');
    expect(items[1]?.artists).toEqual(['-2+3']);
  });

  it('caps rows, columns and cell length', () => {
    const many = ['Title', ...Array.from({ length: ITEMS_MAX + 7 }, (_, i) => `t${String(i)}`)];
    const t = parseCsv(many.join('\n'));
    expect(t.rows).toHaveLength(ITEMS_MAX);
    expect(t.skipped).toBe(7);
    const wide = parseCsv(`${Array.from({ length: 100 }, (_, i) => `c${String(i)}`).join(',')}\n`);
    expect(wide.header).toHaveLength(64);
    const long = parseCsv(`Title\n"${'x'.repeat(50_000)}"\n`);
    expect(long.rows[0]?.[0]).toHaveLength(1000);
  });

  it('decodes UTF-8 with or without a BOM, UTF-16 with a BOM, and Latin-1', () => {
    const text = 'Title,Artist\nCafé,Mötley\n';
    const latin1 = Buffer.from(text, 'latin1');
    const bom8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const be = Buffer.from(le);
    be.swap16(); // FE FF and big-endian code units
    for (const b of [Buffer.from(text), bom8, le, be, latin1]) expect(decodeText(b)).toBe(text);
  });

  it("reads Apple Music's UTF-16 export and never keeps its file locations as songs", () => {
    const p = parse(decodeText(itunes(five)), 'Mix.txt');
    if (p.format !== 'csv') throw new Error('not csv');
    const items = itemsFromTable(
      p.table,
      detectMapping(p.table.header) ?? {
        title: 0,
        artist: null,
        album: null,
        duration: null,
        isrc: null,
      },
    );
    expect(items.map((i) => i.title)).toEqual(five.map((s) => s.title));
    expect(items.map((i) => i.durationMs)).toEqual(
      five.map((s) => Math.round(s.durationMs / 1000) * 1000),
    );
    expect(items.every((i) => i.location === null)).toBe(true);
  });
});

describe('Apple Music and iTunes library XML', () => {
  const road = songs(6, 7);
  const gym = road.slice(2, 4);
  const library = itunesLibrary(
    [
      { name: 'Road', songs: road },
      { name: 'Gym & Run', songs: gym },
    ],
    { podcast: true },
  );

  it("reads the user's playlists in order, not the Library, built-in lists or folders", () => {
    const p = parse(library, 'Library.xml');
    expect(p.format).toBe('itunes');
    const [first, second] = lists(p);
    expect(lists(p).map((l) => l.name)).toEqual(['Road', 'Gym & Run']);
    expect(first?.items.map((i) => i.title)).toEqual(road.map((x) => x.title));
    expect(first?.items.map((i) => i.artists)).toEqual(road.map((x) => [x.artist]));
    expect(first?.items.map((i) => i.album)).toEqual(road.map((x) => x.album));
    expect(first?.items.map((i) => i.durationMs)).toEqual(road.map((x) => x.durationMs));
    // The podcast episode is left out and counted.
    expect(first?.skipped).toBe(1);
    expect(second?.items.map((i) => i.title)).toEqual(gym.map((x) => x.title));
  });

  it('keeps file locations as text, file://localhost/C:/ read as a drive, not a share', () => {
    const [first] = lists(parse(library, 'Library.xml'));
    const x = road[0];
    expect(first?.items[0]?.location).toBe(
      `file:///C:/Users/someone/Music/${encodeURI(`${x?.artist ?? ''}/${x?.title ?? ''}`)}.m4a`,
    );
  });

  it('gives the whole Library when the user has no playlists of their own', () => {
    const p = parse(itunesLibrary([], { library: road }), 'Library.xml');
    expect(lists(p).map((l) => [l.name, l.items.length])).toEqual([['Library', road.length]]);
  });

  it('reads the older "Apple Computer" DOCTYPE and a playlist exported alone', () => {
    const old = library.replace('-//Apple//', '-//Apple Computer//');
    expect(lists(parse(old, 'Road.xml'))).toHaveLength(2);
    const alone = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Tracks</key><dict>
<key>7</key><dict><key>Track ID</key><integer>7</integer><key>Name</key><string>Café &amp; Co</string></dict>
</dict><key>Playlists</key><array><dict><key>Name</key><string>Road</string>
<key>Playlist Items</key><array><dict><key>Track ID</key><integer>7</integer></dict>
<dict><key>Track ID</key><integer>8</integer></dict></array></dict></array></dict></plist>`;
    expect(lists(parse(alone, 'Road.xml'))).toMatchObject([
      { name: 'Road', items: [{ title: 'Café & Co', artists: [] }], skipped: 1 },
    ]);
  });

  it('refuses any other DOCTYPE, an entity, or a plist that is no library', () => {
    const subset = library.replace(PLIST_DOCTYPE, '<!DOCTYPE plist [<!ENTITY x "y">]>');
    const remote = library.replace('http://www.apple.com/', 'http://127.0.0.1:9/');
    const twice = library.replace(PLIST_DOCTYPE, `${PLIST_DOCTYPE}\n${PLIST_DOCTYPE}`);
    for (const text of [subset, remote, twice])
      expect(parsePlaylist({ text, name: 'Library.xml' })).toEqual({
        ok: false,
        error: 'IMPORT_FILE_MALFORMED',
      });
    const prefs =
      '<plist><dict><key>__proto__</key><dict/><key>a</key><string>b</string></dict></plist>';
    expect(parsePlaylist({ text: prefs, name: 'x.xml' })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_MALFORMED',
    });
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });
});

describe('Spotify account data', () => {
  it('reads every playlist in Playlist1.json, leaving podcast episodes out', () => {
    const p = parse(
      spotifyPlaylists([
        { name: 'Road', songs: five },
        { name: 'Gym', songs: five.slice(0, 2) },
      ]),
    );
    expect(p.format).toBe('spotify');
    expect(lists(p).map((l) => [l.name, l.items.length, l.skipped])).toEqual([
      ['Road', 5, 1],
      ['Gym', 2, 1],
    ]);
    expect(lists(p)[0]?.items[0]).toMatchObject({
      title: five[0]?.title,
      artists: [five[0]?.artist],
      album: five[0]?.album,
    });
  });

  it('reads the saved songs in YourLibrary.json as one list without a name', () => {
    const p = parse(spotifyLibrary(five));
    expect(lists(p)).toMatchObject([{ name: null, liked: true }]);
    expect(lists(p)[0]?.items).toHaveLength(5);
  });

  it('reads a local file entry from its URI', () => {
    const json = JSON.stringify({
      playlists: [
        {
          name: 'L',
          items: [
            { track: null, localTrack: { uri: 'spotify:local:Low+Tide:Dunes:Paper+Orbit:201' } },
          ],
        },
      ],
    });
    expect(lists(parse(json))[0]?.items[0]).toMatchObject({
      title: 'Paper Orbit',
      artists: ['Low Tide'],
      album: 'Dunes',
      durationMs: 201_000,
    });
  });

  it('refuses JSON that is neither an export nor JSPF', () => {
    expect(parsePlaylist({ text: '{"hello": 1}', name: 'x.json' })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNSUPPORTED',
    });
    expect(parsePlaylist({ text: '{"playlists": 5}', name: 'x.json' })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_MALFORMED',
    });
  });
});

describe('M3U, XSPF, JSPF and text', () => {
  it('reads M3U8 #EXTINF lines and keeps each path or URL only as text', () => {
    const p = parse(
      m3u8('Night', [
        { song: five[0], location: '../Music/a.mp3' },
        { location: '/x/Low Tide - b.flac' },
        { location: 'https://example.com/c%20d.mp3?x=1' },
      ]),
      'n.m3u8',
    );
    const [l] = lists(p);
    expect(l?.name).toBe('Night');
    expect(l?.items.map((i) => [i.title, i.artists, i.durationMs, i.location])).toEqual([
      [
        five[0]?.title,
        [five[0]?.artist],
        Math.round((five[0]?.durationMs ?? 0) / 1000) * 1000,
        '../Music/a.mp3',
      ],
      ['Low Tide - b', [], null, '/x/Low Tide - b.flac'],
      ['c d', [], null, 'https://example.com/c%20d.mp3?x=1'],
    ]);
  });

  it('reads XSPF with CDATA, entities and namespaces', () => {
    const p = parse(xspf('Walk & Talk', five, (s) => `file:///music/${s.title}.mp3`));
    const [l] = lists(p);
    expect(p.format).toBe('xspf');
    expect(l?.name).toBe('Walk & Talk');
    expect(l?.items[1]).toMatchObject({
      title: five[1]?.title,
      artists: [five[1]?.artist],
      album: five[1]?.album,
      durationMs: five[1]?.durationMs,
      location: `file:///music/${five[1]?.title ?? ''}.mp3`,
    });
  });

  it('reads JSPF with MusicBrainz identifiers', () => {
    const mbid = '0f0b9a5a-9b8e-4c1e-8d8f-1c2b3a4d5e6f';
    const p = parse(jspf('LB', five, [mbid]));
    expect(lists(p)[0]?.items[0]).toMatchObject({ title: five[0]?.title, mbid });
    expect(lists(p)[0]?.items[1]?.mbid).toBeNull();
  });

  it('reads "Artist - Title" lines, numbered or not', () => {
    const p = parse(`1. ${textList(five.slice(0, 2))}\n\n#1 Crush\n`);
    expect(p.format).toBe('text');
    expect(lists(p)[0]?.items.map((i) => [i.artists, i.title])).toEqual([
      [[five[0]?.artist], five[0]?.title],
      [[five[1]?.artist], five[1]?.title],
      [[], '#1 Crush'],
    ]);
  });

  it('tells a pasted CSV from a pasted list', () => {
    expect(parse(csv(five)).format).toBe('csv');
    expect(parse(textList(five)).format).toBe('text');
  });
});

describe('hostile files', () => {
  it.each([
    ['an external entity', hostilePlaylists.xxe],
    ['nested entities', hostilePlaylists.laughs],
    ['an external DTD', hostilePlaylists.externalDtd],
    ['an unclosed element', hostilePlaylists.unclosedXml],
  ])('refuses XML with %s, expanding and fetching nothing', (_, text) => {
    expect(parsePlaylist({ text, name: 'x.xspf' })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_MALFORMED',
    });
  });

  it('refuses unknown entity references and stray markup', () => {
    expect(parseXml('<a>&nbsp;</a>')).toBeNull();
    expect(parseXml('<a>x & y</a>')).toBeNull();
    expect(parseXml('<a>x < y</a>')).toBeNull();
    expect(parseXml('<a></b>')).toBeNull();
    expect(parseXml('<a/><b/>')).toBeNull();
    expect(parseXml(`${'<a>'.repeat(300)}${'</a>'.repeat(300)}`)).toBeNull();
    expect(parseXml('<a x="1>2">&#x1F3B5;&amp;</a>')).toMatchObject({ name: 'a', text: '🎵&' });
  });

  it('strips control characters from every value', () => {
    const p = parse('Low\u0000 Tide\u0007 - Paper\u001b[31m Orbit\n');
    expect(lists(p)[0]?.items[0]).toMatchObject({
      artists: ['Low Tide'],
      title: 'Paper[31m Orbit',
    });
  });

  it('refuses an empty file and reads a file no bigger than the cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-formats-'));
    const empty = join(dir, 'empty.m3u8');
    writeFileSync(empty, '\n\n');
    expect(await runParseJob({ path: empty })).toEqual({ ok: false, error: 'IMPORT_FILE_EMPTY' });
    const big = join(dir, 'big.txt');
    writeFileSync(big, Buffer.alloc(FILE_MAX_BYTES + 1, 0x61));
    expect(await runParseJob({ path: big })).toEqual({ ok: false, error: 'IMPORT_FILE_TOO_LARGE' });
    expect(await runParseJob({ path: dir })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNREADABLE',
    });
    expect(await runParseJob({ path: join(dir, 'gone') })).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNREADABLE',
    });
  });
});

describe('the generated fixture set', () => {
  it('reads every file `npm run gen:fixtures` writes, and refuses the hostile ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-playlist-fixtures-'));
    const formats: Record<string, string> = {};
    for (const name of writePlaylistFixtures(dir)) {
      const r = await runParseJob({ path: join(dir, name) });
      formats[name] = r.ok ? r.value.format : r.error;
    }
    expect(formats).toEqual({
      'exportify.csv': 'csv',
      'tunemymusic.csv': 'csv',
      'soundiiz.csv': 'csv',
      'semicolon.csv': 'csv',
      'latin1.csv': 'csv',
      'itunes-utf16.txt': 'csv',
      'Library.xml': 'itunes',
      'Playlist1.json': 'spotify',
      'YourLibrary.json': 'spotify',
      'mix.m3u8': 'm3u',
      'mix.xspf': 'xspf',
      'mix.jspf': 'jspf',
      'songs.txt': 'text',
      '200-tracks.csv': 'csv',
      'formula.csv': 'csv',
      'xxe.xspf': 'IMPORT_FILE_MALFORMED',
      'laughs.xspf': 'IMPORT_FILE_MALFORMED',
    });
    const big = await runParseJob({ path: join(dir, '200-tracks.csv') });
    expect(big.ok && big.value.format === 'csv' ? big.value.table.rows.length : 0).toBe(200);
    const latin1 = await runParseJob({ path: join(dir, 'latin1.csv') });
    expect(JSON.stringify(latin1)).toContain('Café Ölmotor');
  });
});
