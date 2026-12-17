// What plays from a transcode (phase-4 §4.4, ADR-255), and the magic bytes the transcode vets.
import { describe, expect, it } from 'vitest';
import { AUDIO_MAGIC, sniffAudio } from './audio-magic';
import { fallbackOf, isSkippedDirName, isTrackPath } from './scanner-protocol';

const bytes = (ascii: string, at = 0): Uint8Array => {
  const b = new Uint8Array(64);
  b.set(new TextEncoder().encode(ascii), at);
  return b;
};

describe('fallbackOf', () => {
  it('lossless sources become FLAC, lossy WMA Opus, and Chromium’s own formats stay', () => {
    expect(fallbackOf('a/x.aiff', 'PCM')).toBe('flac');
    expect(fallbackOf('a/x.AIF', null)).toBe('flac');
    expect(fallbackOf('a/x.wv', 'PCM')).toBe('flac');
    expect(fallbackOf('a/x.ape', 'Monkey’s Audio')).toBe('flac');
    expect(fallbackOf('a/x.wma', 'Windows Media Audio V8')).toBe('opus');
    expect(fallbackOf('a/x.wma', 'Windows Media Audio 9 Lossless')).toBe('flac');
    expect(fallbackOf('a/x.m4a', 'ALAC')).toBe('flac');
    expect(fallbackOf('a/x.m4a', 'MPEG-4/AAC')).toBeNull();
    expect(fallbackOf('a/x.flac', 'FLAC')).toBeNull();
    expect(fallbackOf('a/x.mpc', null)).toBeNull();
  });

  it('indexes the fallback formats as tracks, not Musepack', () => {
    expect(isTrackPath('Album/01.wv')).toBe(true);
    expect(isTrackPath('Album/01.mpc')).toBe(false);
  });

  it("skips dot-folders and a Windows drive's recycle bin, not folders merely named like them", () => {
    expect(isTrackPath('$RECYCLE.BIN/S-1-5-21/$RABC123.mp3')).toBe(false);
    expect(isTrackPath('$Recycle.Bin/x.mp3')).toBe(false);
    expect(isTrackPath('System Volume Information/x.mp3')).toBe(false);
    expect(isTrackPath('.Trash-1000/files/x.mp3')).toBe(false);
    expect(isSkippedDirName('$RECYCLE.BIN (old)')).toBe(false);
    expect(isTrackPath('Recycle Bin Blues/01.mp3')).toBe(true);
  });
});

describe('fallback magic bytes', () => {
  it('knows AIFF and AIFF-C, APE and WavPack (with or without an ID3 tag), and ASF', () => {
    const aiff = bytes('FORM');
    aiff.set(new TextEncoder().encode('AIFC'), 8);
    expect(AUDIO_MAGIC.aiff(aiff)).toBe(true);
    expect(AUDIO_MAGIC.aiff(bytes('FORM'))).toBe(false);
    expect(AUDIO_MAGIC.ape(bytes('MAC '))).toBe(true);
    expect(AUDIO_MAGIC.ape(bytes('ID3'))).toBe(true);
    expect(AUDIO_MAGIC.wv(bytes('wvpk'))).toBe(true);
    expect(AUDIO_MAGIC.wv(bytes('#EXTM3U'))).toBe(false);
    const asf = Uint8Array.from([
      0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce,
      0x6c,
    ]);
    expect(AUDIO_MAGIC.wma(asf)).toBe(true);
    expect(sniffAudio(asf)).toBe(true);
    expect(AUDIO_MAGIC.wma(bytes('0&'))).toBe(false);
  });
});
