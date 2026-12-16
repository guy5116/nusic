import { describe, expect, it } from 'vitest';
import { mapToolError } from './errors';

// Output samples: the archive.org line was captured from yt-dlp 2026.12.12; the others are
// transcribed from the messages yt-dlp and YouTube print, which CI must never fetch.
const samples: [string, string[]][] = [
  [
    'YT_BOT_CHECK',
    [
      'ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.',
    ],
  ],
  ['RATE_LIMITED', ['ERROR: [youtube] abc: This content isn’t available, try again later.']],
  ['RATE_LIMITED', ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests']],
  [
    'JS_RUNTIME',
    [
      'WARNING: [youtube] No supported JavaScript runtime could be found.',
      'ERROR: [youtube] abc: Signature solving failed: Some formats may be missing.',
    ],
  ],
  [
    'PO_TOKEN',
    ['ERROR: [youtube] abc: This video requires a GVS PO Token which was not provided.'],
  ],
  ['HTTP_403', ['ERROR: unable to download video data: HTTP Error 403: Forbidden']],
  [
    'NO_FORMAT',
    [
      'ERROR: [youtube] abc: Requested format is not available. Use --list-formats for a list of available formats',
    ],
  ],
  ['UNAVAILABLE', ['ERROR: [youtube] abc: Video unavailable. This video is not available']],
  // Captured from yt-dlp 2026.12.12 (2026-12-16).
  ['UNAVAILABLE', ['ERROR: [youtube] BaW_jenozKc: This video is unavailable']],
  ['UNAVAILABLE', ["ERROR: [youtube] abc: Private video. Sign in if you've been granted access"]],
  [
    'UNAVAILABLE',
    [
      'ERROR: [archive.org] nusic-no-such-item-2026: Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)',
    ],
  ],
  [
    'GEO_BLOCKED',
    ['ERROR: [youtube] abc: The uploader has not made this video available in your country'],
  ],
  [
    'AGE_GATE',
    ['ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate.'],
  ],
  [
    'MEMBERS_ONLY',
    ['ERROR: [youtube] abc: Join this channel to get access to members-only content.'],
  ],
  ['LIVE', ['ERROR: [youtube] abc: This live event will begin in 3 hours.']],
  [
    'TOO_LARGE',
    ['[download] File is larger than max-filesize (2000 bytes > 1000 bytes). Aborting.'],
  ],
  [
    'OFFLINE',
    [
      'ERROR: [youtube] abc: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
    ],
  ],
  [
    'FFMPEG_MISSING',
    [
      'ERROR: Postprocessing: ffprobe and ffmpeg not found. Please install or provide the path using --ffmpeg-location',
    ],
  ],
  ['DISK_FULL', ['ERROR: unable to write data: [Errno 28] No space left on device']],
  ['DOWNLOAD_FAILED', ['ERROR: something nobody has seen before']],
  ['DOWNLOAD_FAILED', []],
];

describe('mapToolError (ytdlp-runner.md §6)', () => {
  it.each(samples)('maps to %s', (code, lines) => {
    const e = mapToolError(lines);
    expect(e.code).toBe(code);
    expect(e.messageKey).toMatch(/^error\.download\./);
    expect(e.detail).toBeUndefined(); // raw output never reaches the UI
  });

  it('prefers what the ERROR line says over earlier warnings', () => {
    const e = mapToolError([
      'WARNING: [youtube] abc: HTTP Error 403 on one client, trying another',
      'ERROR: [youtube] abc: Video unavailable',
    ]);
    expect(e.code).toBe('UNAVAILABLE');
  });

  it('lets a warning that names the cause win over the error it caused', () => {
    // A failed challenge leaves no format; a missing PO token ends in a 403 (yt-dlp 2026.12.06).
    expect(
      mapToolError([
        'WARNING: [youtube] abc: n challenge solving failed: Some formats may be missing.',
        'ERROR: [youtube] abc: Requested format is not available. Use --list-formats for a list of available formats',
      ]).code,
    ).toBe('JS_RUNTIME');
    expect(
      mapToolError([
        'WARNING: [youtube] abc: web_safari client https formats require a GVS PO Token which was not provided. They will be skipped as they may yield HTTP Error 403.',
        'ERROR: unable to download video data: HTTP Error 403: Forbidden',
      ]).code,
    ).toBe('PO_TOKEN');
    // Without one the error stands, and a warning never overrides an error it didn't cause.
    expect(
      mapToolError(['ERROR: unable to download video data: HTTP Error 403: Forbidden']).code,
    ).toBe('HTTP_403');
    expect(
      mapToolError([
        'WARNING: [youtube] No supported JavaScript runtime could be found.',
        "ERROR: [youtube] abc: Private video. Sign in if you've been granted access",
      ]).code,
    ).toBe('UNAVAILABLE');
  });

  it('knows the live filter, whose skip yt-dlp prints only under --no-quiet', () => {
    expect(
      mapToolError([
        '[download] Live at noon does not pass filter (!is_live & live_status!=?is_upcoming), skipping ..',
      ]).code,
    ).toBe('LIVE');
  });
});
