// Minimal ID3v2.4 writer for generated fixtures only (never used by the app; see ADR-009).

function syncsafe(n: number): Buffer {
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

function frame(id: string, body: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(id, 'latin1'),
    syncsafe(body.length),
    Buffer.from([0, 0]),
    body,
  ]);
}

export interface Id3Tags {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  track?: string;
  disc?: string;
  year?: string;
  genre?: string;
  compilation?: boolean;
  cover?: { mime: string; data: Buffer };
  custom?: Record<string, string>;
  /** USLT. */
  lyrics?: string;
  /** SYLT with millisecond times. */
  syncedLyrics?: [ms: number, text: string][];
}

const textFrames: [keyof Id3Tags, string][] = [
  ['title', 'TIT2'],
  ['artist', 'TPE1'],
  ['album', 'TALB'],
  ['albumArtist', 'TPE2'],
  ['track', 'TRCK'],
  ['disc', 'TPOS'],
  ['year', 'TDRC'],
  ['genre', 'TCON'],
];

const UTF8 = Buffer.from([3]);
const NUL = Buffer.from([0]);

export function id3v24(tags: Id3Tags): Buffer {
  const frames: Buffer[] = [];
  for (const [key, id] of textFrames) {
    const value = tags[key];
    if (typeof value === 'string' && value !== '') {
      frames.push(frame(id, Buffer.concat([UTF8, Buffer.from(value, 'utf8')])));
    }
  }
  if (tags.compilation) frames.push(frame('TCMP', Buffer.concat([UTF8, Buffer.from('1')])));
  for (const [desc, value] of Object.entries(tags.custom ?? {})) {
    frames.push(
      frame(
        'TXXX',
        Buffer.concat([UTF8, Buffer.from(desc, 'utf8'), NUL, Buffer.from(value, 'utf8')]),
      ),
    );
  }
  if (tags.lyrics !== undefined) {
    const body = Buffer.concat([UTF8, Buffer.from('eng', 'latin1'), NUL, Buffer.from(tags.lyrics)]);
    frames.push(frame('USLT', body));
  }
  if (tags.syncedLyrics) {
    const entries = tags.syncedLyrics.map(([ms, text]) => {
      const time = Buffer.alloc(4);
      time.writeUInt32BE(ms);
      return Buffer.concat([Buffer.from(text, 'utf8'), NUL, time]);
    });
    // encoding, language, milliseconds, lyrics, an empty descriptor, then text + time pairs
    const head = Buffer.concat([UTF8, Buffer.from('eng', 'latin1'), Buffer.from([2, 1]), NUL]);
    frames.push(frame('SYLT', Buffer.concat([head, ...entries])));
  }
  if (tags.cover) {
    const body = Buffer.concat([
      UTF8,
      Buffer.from(tags.cover.mime, 'latin1'),
      NUL,
      Buffer.from([3]),
      NUL,
      tags.cover.data,
    ]);
    frames.push(frame('APIC', body));
  }
  const all = Buffer.concat(frames);
  return Buffer.concat([
    Buffer.from('ID3', 'latin1'),
    Buffer.from([4, 0, 0]),
    syncsafe(all.length),
    all,
  ]);
}
