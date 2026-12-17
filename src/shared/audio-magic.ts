// What the first bytes of each supported audio format look like (security.md threats 4 and 5):
// the scanner, the tag writer and the analyzer refuse a file that doesn't, such as a playlist
// posing as audio, before anything parses it. One table, so the three can't drift apart.

/** Bytes to read: MPEG audio may start after some padding. */
export const MAGIC_WINDOW = 4096;

const at = (head: Uint8Array, ascii: string, o = 0): boolean =>
  ascii.length <= head.length - o &&
  Array.from(ascii).every((c, i) => head[o + i] === c.charCodeAt(0));
const id3 = (h: Uint8Array): boolean => at(h, 'ID3');

/**
 * Bytes 2 and 3 of a plausible frame header: sync, then no reserved or free-format values,
 * which rules out JPEG and most other binary files. ponytail: one header, not a chain of frames;
 * a random binary can still pass now and then and is then listed as damaged by the parser.
 */
function frameHeader(b1: number, b2: number): boolean {
  if ((b1 & 0xe0) !== 0xe0) return false;
  // ADTS: 12-bit sync, layer 00; sampling index 0–12.
  if ((b1 & 0x06) === 0) return (b1 & 0xf6) === 0xf0 && ((b2 >> 2) & 0x0f) <= 12;
  // MPEG audio: version not reserved; bitrate index not free (0) or bad (15); sample rate not reserved.
  const bitrate = b2 >> 4;
  return ((b1 >> 3) & 0x03) !== 1 && bitrate !== 0 && bitrate !== 15 && ((b2 >> 2) & 0x03) !== 3;
}

/** An MPEG audio or ADTS frame header within the bytes (encoders may leave padding first). */
function mpegFrame(head: Uint8Array): boolean {
  for (let i = 0; i + 2 < head.length; i++) {
    if (head[i] === 0xff && frameHeader(head[i + 1] ?? 0, head[i + 2] ?? 0)) return true;
  }
  return false;
}

/** The ASF header object's GUID, which starts every WMA file. */
const ASF = [
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
];

/** By format: true when the file's first bytes (an ID3v2 tag included) fit it. */
export const AUDIO_MAGIC = {
  mp3: (h: Uint8Array): boolean => id3(h) || mpegFrame(h),
  aac: (h: Uint8Array): boolean => id3(h) || mpegFrame(h),
  m4a: (h: Uint8Array): boolean => at(h, 'ftyp', 4),
  flac: (h: Uint8Array): boolean => at(h, 'fLaC') || id3(h),
  ogg: (h: Uint8Array): boolean => at(h, 'OggS'),
  wav: (h: Uint8Array): boolean => (at(h, 'RIFF') || at(h, 'RF64')) && at(h, 'WAVE', 8),
  // Played from a transcode (phase-4 §4.4).
  wma: (h: Uint8Array): boolean => ASF.every((b, i) => h[i] === b),
  aiff: (h: Uint8Array): boolean => at(h, 'FORM') && (at(h, 'AIFF', 8) || at(h, 'AIFC', 8)),
  ape: (h: Uint8Array): boolean => at(h, 'MAC ') || id3(h),
  wv: (h: Uint8Array): boolean => at(h, 'wvpk') || id3(h),
} as const;

/** True when the bytes (after any ID3v2 tag) start like any format we support. */
export function sniffAudio(head: Uint8Array): boolean {
  const { m4a, ogg, wav, wma, aiff } = AUDIO_MAGIC;
  return (
    at(head, 'fLaC') ||
    ogg(head) ||
    wav(head) ||
    m4a(head) ||
    wma(head) ||
    aiff(head) ||
    at(head, 'MAC ') ||
    at(head, 'wvpk') ||
    mpegFrame(head)
  );
}
