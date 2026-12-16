// yt-dlp output → error codes (ytdlp-runner.md §6). Heuristic patterns, tested against captured
// and transcribed output samples (errors.test.ts, and the fake yt-dlp's scenarios through the
// runner). The raw lines stay in the job's redacted log, behind "Details"; only the code and its
// message key reach the UI, and `fixesFor` (shared/downloads.ts) says what to do about it.
import type { AppError } from '../../shared/result';

/** First match wins, so the more specific patterns come first. */
const PATTERNS: readonly (readonly [RegExp, string, string])[] = [
  [/Sign in to confirm your age/i, 'AGE_GATE', 'error.download.ageGate'],
  [/Sign in to confirm you(?:'|’)re not a bot/i, 'YT_BOT_CHECK', 'error.download.botCheck'],
  [
    /This content isn(?:'|’)t available, try again later|HTTP Error 429/i,
    'RATE_LIMITED',
    'error.download.rateLimited',
  ],
  [
    /No supported JavaScript runtime|challenge solving failed|Signature solving failed/i,
    'JS_RUNTIME',
    'error.download.jsRuntime',
  ],
  [/PO Token/i, 'PO_TOKEN', 'error.download.poToken'],
  [/available in your country|geo.?restrict/i, 'GEO_BLOCKED', 'error.download.geoBlocked'],
  [
    /members[- ]only|Join this channel|Music Premium|premium members/i,
    'MEMBERS_ONLY',
    'error.download.membersOnly',
  ],
  // The last: the download's own live filter (ytdlp-runner.md §1), printed under --no-quiet.
  [
    /live event will begin|Premieres in|live stream|does not pass filter \(!is_live/i,
    'LIVE',
    'error.download.live',
  ],
  [/larger than max-filesize/i, 'TOO_LARGE', 'error.download.tooLarge'],
  [/HTTP Error 403/i, 'HTTP_403', 'error.download.http403'],
  [/Requested format is not available/i, 'NO_FORMAT', 'error.download.noFormat'],
  [
    /Video unavailable|video is unavailable|Private video|This video has been removed|HTTP Error 404|does not exist/i,
    'UNAVAILABLE',
    'error.download.unavailable',
  ],
  [
    /ffmpeg not found|ffprobe not found|ffprobe and ffmpeg not found/i,
    'FFMPEG_MISSING',
    'error.download.ffmpegMissing',
  ],
  [/No space left on device|ENOSPC|Errno 28/i, 'DISK_FULL', 'error.download.diskFull'],
  [
    /Temporary failure in name resolution|Name or service not known|getaddrinfo failed|nodename nor servname|Network is unreachable|Failed to establish a new connection|Connection refused|timed out/i,
    'OFFLINE',
    'error.download.offline',
  ],
];

type Pattern = (typeof PATTERNS)[number];
const first = (text: string, among: readonly Pattern[] = PATTERNS): AppError | null => {
  const hit = among.find(([re]) => re.test(text));
  return hit ? { code: hit[1], messageKey: hit[2] } : null;
};
/** Warnings that explain the error after them: a failed challenge, a missing PO token. */
const CAUSES = PATTERNS.filter(([, code]) => code === 'JS_RUNTIME' || code === 'PO_TOKEN');
/** What those causes end in: no format left, or a 403. */
const CONSEQUENCES = new Set(['NO_FORMAT', 'HTTP_403']);

/**
 * The error a failed yt-dlp run reports, from its output: what the ERROR lines say, else any
 * line. yt-dlp reports a failed challenge or a missing PO token as a warning, then fails for
 * want of a format or with a 403; the warning names the fix (ytdlp-runner.md §5), so it wins.
 */
export function mapToolError(lines: readonly string[]): AppError {
  const all = lines.join('\n');
  const error = first(lines.filter((l) => l.startsWith('ERROR:')).join('\n')) ?? first(all);
  if (error === null || CONSEQUENCES.has(error.code)) {
    const cause = first(all, CAUSES);
    if (cause) return cause;
  }
  return error ?? { code: 'DOWNLOAD_FAILED', messageKey: 'error.download.failed' };
}
