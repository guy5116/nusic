// Every yt-dlp option Nusic passes (ytdlp-runner.md §1, §4). The runner (2.2) builds its argument
// lists from these only; the contract test checks each against the binary's `--help` (rule 9),
// recorded in CI and live in `npm run test:net`.
export const YTDLP_FLAGS = [
  '--ignore-config',
  '--no-plugin-dirs',
  '--js-runtimes',
  '--no-js-runtimes',
  '--cache-dir',
  '--socket-timeout',
  '--flat-playlist',
  '-J',
  '--extractor-args',
  '--no-playlist',
  '--ffmpeg-location',
  '--paths',
  '--output',
  '--format',
  '--extract-audio',
  '--audio-quality',
  '--audio-format',
  '--write-thumbnail',
  '--convert-thumbnails',
  '--sponsorblock-remove',
  '--no-sponsorblock',
  '--split-chapters',
  '--embed-chapters',
  '--match-filters',
  '--max-filesize',
  '--no-overwrites',
  '--no-mtime',
  '--retries',
  '--fragment-retries',
  '--sleep-requests',
  '--newline',
  '--progress',
  '--progress-delta',
  '--progress-template',
  '--print',
  '--no-quiet',
  '--download-sections',
  '--cookies-from-browser',
  '-I',
  '--version',
] as const;

/** The options `yt-dlp --help` lists: every `-x` or `--long-name` that starts an option line. */
export function helpFlags(help: string): Set<string> {
  const flags = new Set<string>();
  for (const line of help.split(/\r?\n/)) {
    const m = /^\s+(-[^\s,]+(?:,\s+-[^\s,]+)*)/.exec(line);
    for (const f of m?.[1]?.split(/,\s+/) ?? []) flags.add(f);
  }
  return flags;
}
