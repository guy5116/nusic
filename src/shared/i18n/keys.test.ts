import { describe, expect, it } from 'vitest';
import { commandList } from '../commands';
import { settingList } from '../settings';
import { hasKey } from './index';

describe('i18n keys', () => {
  it('exist for every command and setting', () => {
    const keys = [
      ...commandList.map((c) => c.titleKey),
      ...settingList.flatMap((s) => [s.labelKey, s.descriptionKey]),
    ];
    expect(keys.filter((k) => !hasKey(k))).toEqual([]);
  });
});
