// OS media controls (ADR-007): the engine's MediaSession handlers only report an action; main
// turns it into a transport command and dispatches it as `mpris` (Linux) or `smtc` (Windows,
// macOS), so the origin allowlist (architecture.md §5) decides what the OS may do.
import type { CommandId, CommandOrigin } from '../../shared/commands';
import { SEEK_STEP_SECONDS, type MediaAction } from '../../shared/player';

/** The dispatcher validates `args` against the command's schema (and the unit test does). */
export function mediaCommand(a: MediaAction): { id: CommandId; args: object } {
  switch (a.action) {
    case 'play':
      return { id: 'playback.play', args: {} };
    case 'pause':
      return { id: 'playback.pause', args: {} };
    case 'stop':
      return { id: 'playback.stop', args: {} };
    case 'nexttrack':
      return { id: 'queue.next', args: {} };
    case 'previoustrack':
      return { id: 'queue.previous', args: {} };
    // MPRIS Seek and SMTC arrive without an offset (spike S1), so they use the keyboard step.
    case 'seekforward':
      return { id: 'player.seek', args: { by: SEEK_STEP_SECONDS } };
    case 'seekbackward':
      return { id: 'player.seek', args: { by: -SEEK_STEP_SECONDS } };
    case 'seekto':
      return { id: 'player.seek', args: { to: a.seekTime } };
  }
}

export const mediaOrigin = (platform: NodeJS.Platform): Extract<CommandOrigin, 'mpris' | 'smtc'> =>
  platform === 'linux' ? 'mpris' : 'smtc';
