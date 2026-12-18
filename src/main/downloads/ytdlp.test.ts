import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_ENTRIES } from '../../shared/import';
import { helpFlags, YTDLP_FLAGS } from '../tools/ytdlp-flags';
import { clipSection, findQueries, searchArgs } from './candidates';
import { downloadArgs, isLive, isPlaylist, parseLine, ResolveSchema, resolveArgs } from './ytdlp';

const fixtures = join(import.meta.dirname, '../../../tests/fixtures');
const scenario = (name: string): string[] =>
  readFileSync(join(fixtures, 'fake-tools/scenarios', name), 'utf8')
    .split('\n')
    .filter((l) => /^(out|err) /.test(l))
    .map((l) => l.slice(4));

const opts = {
  deno: null,
  cacheDir: '/c',
  ffmpegDir: '/usr/bin',
  staging: '/s',
  tmp: '/s/.tmp',
  format: 'mp3',
  mp3Quality: 'v0',
} as const;
const url = 'https://www.youtube.com/watch?v=abc';

/** The options in an argument list: everything before `--` that starts with a dash. */
const flagsOf = (args: string[]): string[] =>
  args.slice(0, args.indexOf('--')).filter((a) => a.startsWith('-'));

describe('yt-dlp arguments (ytdlp-runner.md §1)', () => {
  const lists = [
    resolveArgs(opts, url),
    downloadArgs(opts, url),
    downloadArgs({ ...opts, deno: '/d/deno' }, url),
    downloadArgs({ ...opts, format: 'original' }, url),
    downloadArgs({ ...opts, sponsorblock: true, splitChapters: true }, url),
    // Find music (phase-2 §2.6): the candidate search and a preview clip.
    searchArgs({ cacheDir: '/c' }, findQueries('q')),
    downloadArgs({ ...opts, format: 'original', section: clipSection(null) }, url),
    // A followed channel's newest uploads (phase-3 §3.6, ADR-214).
    resolveArgs(opts, url, 50),
  ];

  it('read only a followed channel’s newest uploads, with -I', () => {
    expect(lists[7]?.join(' ')).toContain('-I :50 -J -- ');
    expect(lists[0]).not.toContain('-I');
  });

  it('cut SponsorBlock segments and split by chapters only when asked (phase-2 §2.5)', () => {
    const plain = downloadArgs(opts, url);
    expect(plain).toContain('--no-sponsorblock');
    expect(plain).not.toContain('--split-chapters');
    expect(plain).toContain('--embed-chapters'); // phase-7 §7.3, ADR-483
    expect(plain).not.toContain('--sponsorblock-remove');
    const both = lists[4] ?? [];
    expect(both.join(' ')).toContain('--sponsorblock-remove music_offtopic');
    expect(both).not.toContain('--no-sponsorblock');
    expect(both).toContain('--split-chapters');
    expect(both).not.toContain('--embed-chapters');
    expect(lists[6]).not.toContain('--embed-chapters'); // a Find music preview clip
  });

  it('convert to MP3 at the chosen quality, or keep the original stream, with the thumbnail', () => {
    const after = (args: string[], flag: string): string | undefined =>
      args[args.indexOf(flag) + 1];
    const q = (mp3Quality: 'v0' | 'v2' | '320'): string | undefined =>
      after(downloadArgs({ ...opts, mp3Quality }, url), '--audio-quality');
    expect([q('v0'), q('v2'), q('320')]).toEqual(['0', '2', '320K']);
    expect(after(downloadArgs(opts, url), '--audio-format')).toBe('mp3');
    const original = downloadArgs({ ...opts, format: 'original' }, url);
    expect(original).not.toContain('--audio-format');
    expect(original).not.toContain('--audio-quality');
    for (const args of [original, downloadArgs(opts, url)]) {
      expect(args).toContain('--extract-audio');
      expect(after(args, '--convert-thumbnails')).toBe('jpg');
      expect(args).toContain('--write-thumbnail');
      // Audio, thumbnail and chapter files are all named by the item's ID, never its title.
      const outputs = args.flatMap((a, i) => (args[i - 1] === '--output' ? [a] : []));
      expect(outputs.map((t) => t.replace(/^(?:thumbnail|chapter):/u, ''))).toEqual([
        '%(id)s.%(ext)s',
        '%(id)s.%(ext)s',
        '%(id)s.%(section_number)03d.%(ext)s',
      ]);
    }
  });

  it('use only flags in YTDLP_FLAGS, and the recorded --help lists each (ADR-099)', () => {
    const help = helpFlags(readFileSync(join(fixtures, 'ytdlp-help.txt'), 'utf8'));
    for (const args of lists)
      for (const f of flagsOf(args)) {
        expect(YTDLP_FLAGS).toContain(f);
        expect(help.has(f)).toBe(true);
      }
  });

  it('end with `--` and the URL, never load configs or plugins, and pick the JS runtime', () => {
    for (const args of lists) {
      // The search has its two queries as targets; everything else, the URL.
      const targets = args === lists[5] ? findQueries('q').map((q) => `ytsearch10:${q}`) : [url];
      expect(args.slice(-targets.length - 1)).toEqual(['--', ...targets]);
      expect(args.slice(0, 2)).toEqual(['--ignore-config', '--no-plugin-dirs']);
    }
    expect(lists[5]).toContain('--no-js-runtimes');
    expect(lists[1]).toContain('--no-js-runtimes');
    expect(lists[2]?.join(' ')).toContain('--js-runtimes deno:/d/deno');
    expect(lists[1]).not.toContain('--cookies-from-browser');
  });
});

describe('parseLine', () => {
  it('reads the captured download output', () => {
    const kinds = scenario('ok.download').map((l) => parseLine(l));
    expect(kinds.map((k) => k.kind)).toEqual([
      'pp',
      'pp',
      'progress',
      'progress',
      'progress',
      'progress',
      'pp',
      'pp',
      'pp',
      'pp',
      'done',
    ]);
    expect(kinds[0]).toEqual({ kind: 'pp', status: 'started', name: 'ThumbnailsConvertor' });
    expect(kinds[5]).toMatchObject({ kind: 'progress', status: 'finished', fraction: 1 });
    expect(kinds[4]).toMatchObject({ kind: 'progress', status: 'downloading', eta: 0 });
    expect((kinds[4] as { speed: number }).speed).toBeGreaterThan(0);
    expect(kinds[6]).toEqual({ kind: 'pp', status: 'started', name: 'ExtractAudio' });
  });

  it('treats malformed or unknown sentinels and plain text as log lines', () => {
    for (const l of [
      'NUSIC_DONE {not json}',
      'NUSIC_DONE {"title": "no id"}',
      'NUSIC_PROGRESS []',
      'NUSIC_OTHER {}',
      '[download] Destination: x',
    ])
      expect(parseLine(l)).toEqual({ kind: 'log', text: l });
  });

  it('drops a NUSIC_DONE field that does not fit, keeping the line', () => {
    const line = `NUSIC_DONE ${JSON.stringify({ id: 'x1', title: 'T', track_number: 1.5, genres: Array(101).fill('g') })}`;
    expect(parseLine(line)).toEqual({
      kind: 'done',
      info: { id: 'x1', title: 'T', track_number: null, genres: null },
    });
  });

  it('classifies resolves: single item, playlist, live', () => {
    const parse = (name: string) => ResolveSchema.parse(JSON.parse(scenario(name)[0] ?? ''));
    const ok = parse('ok.resolve');
    expect([isPlaylist(ok), isLive(ok), ok.duration]).toEqual([false, false, 32.35]);
    expect(isPlaylist(parse('playlist.resolve'))).toBe(true);
    expect(isLive(parse('live.resolve'))).toBe(true);
  });

  it('reads the entries of a captured playlist and the chapters of an item', () => {
    const parse = (name: string) => ResolveSchema.parse(JSON.parse(scenario(name)[0] ?? ''));
    const ia = parse('ia-chopin.resolve');
    expect(ia.entries).toHaveLength(104);
    expect(ia.entries?.[0]).toMatchObject({
      id: 'musopen-chopin/Allegro de Concert Op. 46 in A Major.m4a',
      track: 'Allegro de concert, Op. 46 in A major',
    });
    expect(ia.entries?.[0]?.url).toMatch(/^https:\/\/archive\.org\/download\/musopen-chopin\//);
    const ch = parse('chapters.resolve');
    expect(ch.chapters?.map((c) => c.title)).toEqual(['Opening', 'Middle Part', 'Finale']);
  });

  it('keeps the entries that parse, and at most MAX_ENTRIES', () => {
    const many = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => ({ id: `e${i}` }));
    const r = ResolveSchema.parse({ id: 'p', entries: [{ title: 'no id' }, ...many] });
    expect(r.entries).toHaveLength(MAX_ENTRIES - 1);
  });
});
