// `nusic --status` (phase-5 §5.3, ADR-332). The running Nusic keeps a small file in userData with
// what is playing; the instance `--status` starts reads it, prints one line of JSON and exits. A
// status bar can run it every second: it never starts Nusic or shows a window. No file paths.
import { z } from 'zod';

export const STATUS_FILE = 'status.json';

export const StatusFileSchema = z.object({
  trackId: z.number().int().positive().nullable(),
  playing: z.boolean(),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  /** Seconds, as of `at`. */
  position: z.number().nonnegative(),
  /** Seconds; 0 when unknown. */
  duration: z.number().nonnegative(),
  /** Epoch ms when `position` was read. */
  at: z.number().int(),
});
export type StatusFile = z.output<typeof StatusFileSchema>;

/** A playing position this far from where the last write says it should be was a seek. */
const DRIFT_S = 2;

/** The line `--status` prints; `file` is the parsed status file, if any. */
export function statusLine(running: boolean, file: unknown, now: number): string {
  const s = StatusFileSchema.safeParse(file);
  if (!running || !s.success || s.data.trackId === null)
    return JSON.stringify({ running, state: 'stopped' });
  const f = s.data;
  const moved = f.position + (f.playing ? Math.max(0, now - f.at) / 1000 : 0);
  const position = f.duration > 0 ? Math.min(moved, f.duration) : moved;
  return JSON.stringify({
    running,
    state: f.playing ? 'playing' : 'paused',
    trackId: f.trackId,
    title: f.title,
    artist: f.artist,
    position: Math.round(position * 10) / 10,
    duration: Math.round(f.duration * 10) / 10,
  });
}

/**
 * Writes the status file when what plays changes, or after a seek. Position moves with the clock
 * in between, so a playing track is not rewritten every engine report.
 */
export function statusWriter(
  write: (s: StatusFile) => void,
): (s: Omit<StatusFile, 'at'>, now: number) => void {
  let last: StatusFile | null = null;
  return (s, now) => {
    const expected = last ? last.position + (last.playing ? (now - last.at) / 1000 : 0) : 0;
    const same =
      last !== null &&
      last.trackId === s.trackId &&
      last.playing === s.playing &&
      last.title === s.title &&
      last.artist === s.artist &&
      last.duration === s.duration &&
      Math.abs(expected - s.position) < DRIFT_S;
    if (same) return;
    last = { ...s, at: now };
    write(last);
  };
}
