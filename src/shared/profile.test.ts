import { describe, expect, it } from 'vitest';
import { dueEntry, freeName, ProfileNameSchema } from './profile';

describe('profile names', () => {
  it('are file names on every OS, as typed', () => {
    for (const ok of ['Default', 'Night', 'Late night', 'Café', 'Work 2', "Ann's"])
      expect(ProfileNameSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      '',
      ' Night',
      'Night ',
      'a/b',
      'a\\b',
      '..',
      '.hidden',
      'CON',
      'nul',
      'x:y',
      'a'.repeat(41),
    ])
      expect(ProfileNameSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('are made unique, case aside', () => {
    expect(freeName('Night', ['Default'])).toBe('Night');
    expect(freeName('night', ['Default', 'Night', 'Night 2'])).toBe('night 3');
    expect(freeName('x'.repeat(40), ['x'.repeat(40)])).toBe(`${'x'.repeat(38)} 2`);
    // Never half an emoji.
    const emoji = `${'a'.repeat(37)}🎧`;
    expect(freeName(emoji, [emoji])).toBe(`${'a'.repeat(37)} 2`);
    expect(ProfileNameSchema.safeParse(freeName(emoji, [emoji])).success).toBe(true);
    expect(ProfileNameSchema.safeParse('a\ud83c').success).toBe(false);
  });
});

describe('dueEntry', () => {
  const schedule = [
    { at: '18:00', profile: 'Night' },
    { at: '09:00', profile: 'Work' },
  ];
  const at = (h: number, m = 0) => new Date(2026, 11, 17, h, m);

  it('is the latest entry at or before now, else the last of yesterday', () => {
    expect(dueEntry(schedule, at(9))?.profile).toBe('Work');
    expect(dueEntry(schedule, at(17, 59))?.profile).toBe('Work');
    expect(dueEntry(schedule, at(18))?.profile).toBe('Night');
    expect(dueEntry(schedule, at(3))?.profile).toBe('Night');
    expect(dueEntry([], at(3))).toBeNull();
  });
});
