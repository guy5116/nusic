// Playlist files for the import adapters (phase-3 §3.1, testing.md §5). Songs are made up from
// word lists, so no real personal data is ever committed. Tests build what they need from these
// functions; `npm run gen:fixtures` also writes a set to tests/fixtures/generated/playlists/,
// including the 200-track CSV that 3.2's end-to-end criterion uses.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Song {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  isrc: string;
}

const ADJ = ['Silver', 'Quiet', 'Electric', 'Paper', 'Golden', 'Hollow', 'Neon', 'Velvet', 'Wild'];
const NOUN = ['River', 'Engine', 'Harbor', 'Garden', 'Signal', 'Lantern', 'Orbit', 'Meadow'];
const BAND = ['The Static', 'Low Tide', 'Marigold', 'North Atlas', 'Kite Club', 'Dune Sisters'];

/** `n` distinct made-up songs, the same for the same `seed`. */
export function songs(n: number, seed = 1): Song[] {
  let s = seed >>> 0 || 1;
  const rand = (k: number): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) % k;
  };
  return Array.from({ length: n }, (_, i) => {
    const pick = <T>(xs: readonly T[]): T => xs[rand(xs.length)] as T;
    return {
      title: `${pick(ADJ)} ${pick(NOUN)} ${String(i + 1)}`,
      artist: pick(BAND),
      album: `${pick(ADJ)} ${pick(NOUN)}s`,
      durationMs: 120_000 + rand(240) * 1000,
      isrc: `ZZNUS26${String(i + 1).padStart(5, '0')}`,
    };
  });
}

const quote = (v: string): string => (/[",;\t\n\r]/u.test(v) ? `"${v.replace(/"/gu, '""')}"` : v);
const rows = (cells: string[][], d: string): string =>
  cells.map((r) => r.map(quote).join(d)).join('\r\n') + '\r\n';

/** CSV in a known exporter's shape. */
export function csv(
  list: readonly Song[],
  style: 'exportify' | 'tunemymusic' | 'soundiiz' | 'semicolon' = 'exportify',
): string {
  switch (style) {
    case 'exportify':
      return rows(
        [
          ['Track URI', 'Track Name', 'Artist Name(s)', 'Album Name', 'Duration (ms)', 'ISRC'],
          ...list.map((x, i) => [
            `spotify:track:${String(i).padStart(22, '0')}`,
            x.title,
            x.artist,
            x.album,
            String(x.durationMs),
            x.isrc,
          ]),
        ],
        ',',
      );
    case 'tunemymusic':
      return rows(
        [
          ['Track name', 'Artist name', 'Album', 'Playlist name', 'Type', 'ISRC'],
          ...list.map((x) => [x.title, x.artist, x.album, 'Mix', 'Playlist', x.isrc]),
        ],
        ',',
      );
    case 'soundiiz':
      return rows(
        [
          ['title', 'artist', 'album', 'isrc'],
          ...list.map((x) => [x.title, x.artist, x.album, x.isrc]),
        ],
        ',',
      );
    case 'semicolon':
      return rows(
        [
          ['Title', 'Artist', 'Länge'],
          ...list.map((x) => [x.title, x.artist, clock(x.durationMs)]),
        ],
        ';',
      );
  }
}

const clock = (ms: number): string =>
  `${String(Math.floor(ms / 60_000))}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Apple Music / iTunes "Export Playlist" text: tab-separated, UTF-16 LE with a BOM, Time in s. */
export function itunes(list: readonly Song[]): Buffer {
  const head = ['Name', 'Artist', 'Composer', 'Album', 'Genre', 'Time', 'Location'];
  const body = list.map((x) => [
    x.title,
    x.artist,
    '',
    x.album,
    'Rock',
    String(Math.round(x.durationMs / 1000)),
    `C:\\Users\\someone\\Music\\${x.artist}\\${x.title}.m4a`,
  ]);
  const text = [head, ...body].map((r) => r.join('\t')).join('\r') + '\r';
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

/** Spotify's account data export, Playlist1.json. */
export function spotifyPlaylists(
  lists: readonly { name: string; songs: readonly Song[] }[],
): string {
  return JSON.stringify({
    playlists: lists.map((l) => ({
      name: l.name,
      lastModifiedDate: '2026-01-02',
      collaborators: [],
      items: [
        ...l.songs.map((x, i) => ({
          track: {
            trackName: x.title,
            artistName: x.artist,
            albumName: x.album,
            trackUri: `spotify:track:${String(i).padStart(22, '0')}`,
          },
          episode: null,
          audiobook: null,
          localTrack: null,
          addedDate: '2026-01-02',
        })),
        // A podcast episode is not a song.
        { track: null, episode: { episodeName: 'Ep 1', showName: 'Show' }, localTrack: null },
      ],
      description: null,
      numberOfFollowers: 0,
    })),
  });
}

/** Spotify's account data export, YourLibrary.json (saved songs). */
export function spotifyLibrary(list: readonly Song[]): string {
  return JSON.stringify({
    tracks: list.map((x, i) => ({
      artist: x.artist,
      album: x.album,
      track: x.title,
      uri: `spotify:track:${String(i).padStart(22, '0')}`,
    })),
    albums: [],
    shows: [],
    episodes: [],
    bannedTracks: [],
    artists: [],
    bannedArtists: [],
    other: [],
  });
}

/** M3U8 with `#EXTINF` lines before each path or URL. */
export function m3u8(
  name: string,
  entries: readonly { song?: Song | undefined; location: string }[],
): string {
  return [
    '#EXTM3U',
    `#PLAYLIST:${name}`,
    ...entries.flatMap((e) => [
      ...(e.song
        ? [
            `#EXTINF:${String(Math.round(e.song.durationMs / 1000))},${e.song.artist} - ${e.song.title}`,
          ]
        : []),
      e.location,
    ]),
  ].join('\n');
}

const xml = (s: string): string =>
  s.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

export function xspf(title: string, list: readonly Song[], location?: (s: Song) => string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<playlist version="1" xmlns="http://xspf.org/ns/0/">
  <title>${xml(title)}</title>
  <trackList>
${list
  .map(
    (x) => `    <track>
${location ? `      <location>${xml(location(x))}</location>\n` : ''}      <title>${xml(x.title)}</title>
      <creator>${xml(x.artist)}</creator>
      <album><![CDATA[${x.album}]]></album>
      <duration>${String(x.durationMs)}</duration>
    </track>`,
  )
  .join('\n')}
  </trackList>
</playlist>
`;
}

export function jspf(title: string, list: readonly Song[], mbids: readonly string[] = []): string {
  return JSON.stringify({
    playlist: {
      title,
      creator: 'someone',
      track: list.map((x, i) => ({
        title: x.title,
        creator: x.artist,
        album: x.album,
        duration: x.durationMs,
        ...(mbids[i] ? { identifier: [`https://musicbrainz.org/recording/${mbids[i]}`] } : {}),
      })),
    },
  });
}

/** Apple's plist DOCTYPE, which every library export carries. */
export const PLIST_DOCTYPE =
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">';

/**
 * Apple Music's or iTunes' library export (File > Library > Export Library…), shaped as the
 * Windows app writes it: every song in `Tracks` by ID, then the Library, the built-in Music
 * playlist, a folder, and the user's playlists. `podcast` adds an episode to the first list.
 */
export function itunesLibrary(
  lists: readonly { name: string; songs: readonly Song[] }[],
  opts: { podcast?: boolean; library?: readonly Song[] } = {},
): string {
  const ids = new Map<Song, number>();
  for (const x of [...(opts.library ?? []), ...lists.flatMap((l) => l.songs)])
    if (!ids.has(x)) ids.set(x, 1000 + ids.size * 2);
  const kv = (k: string, v: string): string => `<key>${xml(k)}</key>${v}`;
  const str = (v: string): string => `<string>${xml(v)}</string>`;
  const int = (n: number): string => `<integer>${String(n)}</integer>`;
  const track = (x: Song, id: number): string =>
    `\t\t${kv(String(id), '')}\n\t\t<dict>\n${[
      kv('Track ID', int(id)),
      kv('Name', str(x.title)),
      kv('Artist', str(x.artist)),
      kv('Album', str(x.album)),
      kv('Genre', str('Rock')),
      kv('Total Time', int(x.durationMs)),
      kv('Date Added', '<date>2026-01-02T10:00:00Z</date>'),
      kv('Persistent ID', str(id.toString(16).toUpperCase().padStart(16, '0'))),
      kv('Track Type', str('File')),
      kv(
        'Location',
        str(`file://localhost/C:/Users/someone/Music/${encodeURI(`${x.artist}/${x.title}`)}.m4a`),
      ),
    ]
      .map((l) => `\t\t\t${l}`)
      .join('\n')}\n\t\t</dict>`;
  const episode = 999;
  const playlist = (head: string[], items: number[]): string =>
    `\t\t<dict>\n${[
      ...head,
      kv(
        'Playlist Items',
        `\n\t\t\t<array>\n${items.map((i) => `\t\t\t\t<dict>${kv('Track ID', int(i))}</dict>`).join('\n')}\n\t\t\t</array>`,
      ),
    ]
      .map((l) => `\t\t\t${l}`)
      .join('\n')}\n\t\t</dict>`;
  const all = [...ids.values()];
  return `<?xml version="1.0" encoding="UTF-8"?>
${PLIST_DOCTYPE}
<plist version="1.0">
<dict>
\t${kv('Major Version', int(1))}
\t${kv('Application Version', str('1.4.5.7'))}
\t${kv('Show Content Ratings', '<true/>')}
\t${kv('Music Folder', str('file://localhost/C:/Users/someone/Music/'))}
\t${kv('Library Persistent ID', str('0123456789ABCDEF'))}
\t<key>Tracks</key>
\t<dict>
${[...ids].map(([x, id]) => track(x, id)).join('\n')}
${
  opts.podcast
    ? `\t\t${kv(String(episode), '')}<dict>${kv('Track ID', int(episode))}${kv('Name', str('Episode 1'))}${kv('Podcast', '<true/>')}</dict>`
    : ''
}
\t</dict>
\t<key>Playlists</key>
\t<array>
${[
  playlist([kv('Name', str('Library')), kv('Master', '<true/>'), kv('Visible', '<false/>')], all),
  playlist([kv('Name', str('Music')), kv('Distinguished Kind', int(4))], all),
  playlist([kv('Name', str('Old stuff')), kv('Folder', '<true/>')], []),
  ...lists.map((l, i) =>
    playlist(
      [kv('Name', str(l.name)), kv('Playlist ID', int(100 + i))],
      [...l.songs.map((x) => ids.get(x) ?? 0), ...(opts.podcast && i === 0 ? [episode] : [])],
    ),
  ),
].join('\n')}
\t</array>
</dict>
</plist>
`;
}

/** One "Artist - Title" per line. */
export const textList = (list: readonly Song[]): string =>
  list.map((x) => `${x.artist} - ${x.title}`).join('\n');

/** Hostile inputs (security.md threats 17 and 19). */
export const hostilePlaylists = {
  formulaCsv: rows(
    [
      ['Track Name', 'Artist Name(s)'],
      ['=HYPERLINK("http://127.0.0.1/x","click")', "+cmd|' /C calc'!A0"],
      ["@SUM(1+1)*cmd|' /C calc'!A0", '-2+3'],
    ],
    ',',
  ),
  xxe: `<?xml version="1.0"?>
<!DOCTYPE playlist [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<playlist xmlns="http://xspf.org/ns/0/"><trackList><track><title>&xxe;</title></track></trackList></playlist>`,
  laughs: `<?xml version="1.0"?>
<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]>
<playlist><trackList><track><title>&lol2;</title></track></trackList></playlist>`,
  externalDtd: `<?xml version="1.0"?>
<!DOCTYPE playlist SYSTEM "http://127.0.0.1:9/playlist.dtd">
<playlist><trackList><track><title>x</title></track></trackList></playlist>`,
  unclosedXml: '<playlist><trackList><track><title>x</title></track>',
  outsideM3u: (outsideFile: string, fileUrl: string, url: string): string =>
    [
      '#EXTM3U',
      '#EXTINF:100,Nobody - Etc Passwd',
      '../../../../etc/passwd',
      '/etc/shadow',
      'C:\\Windows\\win.ini',
      outsideFile,
      url,
      fileUrl,
    ].join('\n'),
} as const;

/** One file per format, and the 200-track CSV for 3.2's end-to-end criterion, into `dir`. */
export function writePlaylistFixtures(dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const list = songs(25);
  const files: [string, string | Buffer][] = [
    ['exportify.csv', csv(list)],
    ['tunemymusic.csv', csv(list, 'tunemymusic')],
    ['soundiiz.csv', csv(list, 'soundiiz')],
    ['semicolon.csv', csv(list, 'semicolon')],
    [
      'latin1.csv',
      Buffer.from(
        csv([
          ...list,
          {
            title: 'Café Ölmotor',
            artist: 'Mötley Été',
            album: 'Ça',
            durationMs: 200_000,
            isrc: 'ZZNUS2699999',
          },
        ]),
        'latin1',
      ),
    ],
    ['itunes-utf16.txt', itunes(list)],
    [
      'Library.xml',
      itunesLibrary([
        { name: 'Road', songs: list },
        { name: 'Gym', songs: list.slice(0, 5) },
      ]),
    ],
    [
      'Playlist1.json',
      spotifyPlaylists([
        { name: 'Road', songs: list },
        { name: 'Gym', songs: list.slice(0, 5) },
      ]),
    ],
    ['YourLibrary.json', spotifyLibrary(list)],
    [
      'mix.m3u8',
      m3u8(
        'Mix',
        list.map((song) => ({ song, location: `../Music/${song.artist}/${song.title}.mp3` })),
      ),
    ],
    ['mix.xspf', xspf('Mix', list)],
    ['mix.jspf', jspf('Mix', list)],
    ['songs.txt', textList(list)],
    ['200-tracks.csv', csv(songs(200, 3))],
    ['formula.csv', hostilePlaylists.formulaCsv],
    ['xxe.xspf', hostilePlaylists.xxe],
    ['laughs.xspf', hostilePlaylists.laughs],
  ];
  return files.map(([name, body]) => {
    writeFileSync(join(dir, name), body);
    return name;
  });
}
