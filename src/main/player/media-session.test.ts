import { describe, expect, it } from 'vitest';
import { commandById, originAllows } from '../../shared/commands';
import { MediaActionSchema, type MediaAction } from '../../shared/player';
import { mediaCommand, mediaOrigin } from './media-session';

const actions: MediaAction[] = [
  { action: 'play' },
  { action: 'pause' },
  { action: 'stop' },
  { action: 'nexttrack' },
  { action: 'previoustrack' },
  { action: 'seekforward' },
  { action: 'seekbackward' },
  { action: 'seekto', seekTime: 61.5 },
];

describe('OS media actions', () => {
  it('map to transport commands with the 5 s seek step', () => {
    expect(actions.map(mediaCommand)).toEqual([
      { id: 'playback.play', args: {} },
      { id: 'playback.pause', args: {} },
      { id: 'playback.stop', args: {} },
      { id: 'queue.next', args: {} },
      { id: 'queue.previous', args: {} },
      { id: 'player.seek', args: { by: 5 } },
      { id: 'player.seek', args: { by: -5 } },
      { id: 'player.seek', args: { to: 61.5 } },
    ]);
  });

  it('are commands both OS origins may dispatch, with valid args', () => {
    for (const a of actions) {
      const { id, args } = mediaCommand(a);
      expect(commandById.get(id)?.args.safeParse(args).success).toBe(true);
      expect(originAllows('mpris', id)).toBe(true);
      expect(originAllows('smtc', id)).toBe(true);
    }
  });

  it('come from Linux as mpris, from Windows and macOS as smtc', () => {
    expect(mediaOrigin('linux')).toBe('mpris');
    expect(mediaOrigin('win32')).toBe('smtc');
    expect(mediaOrigin('darwin')).toBe('smtc');
  });

  it('reject what MediaSession never sends', () => {
    expect(MediaActionSchema.safeParse({ action: 'seekto' }).success).toBe(false);
    expect(MediaActionSchema.safeParse({ action: 'seekto', seekTime: -1 }).success).toBe(false);
    expect(MediaActionSchema.safeParse({ action: 'skipad' }).success).toBe(false);
  });
});
