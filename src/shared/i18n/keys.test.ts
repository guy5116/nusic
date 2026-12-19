import { describe, expect, it } from 'vitest';
import { commandList } from '../commands';
import { APP_NAME } from '../constants';
import { settingList } from '../settings';
import en from './en.json';
import { hasKey, t } from './index';

describe('i18n keys', () => {
  it('exist for every command and setting', () => {
    const keys = [
      ...commandList.map((c) => c.titleKey),
      ...settingList.flatMap((s) => [s.labelKey, s.descriptionKey, s.performanceKey ?? s.labelKey]),
    ];
    expect(keys.filter((k) => !hasKey(k))).toEqual([]);
  });

  it('name the app through {{app}}, never literally (constants.ts)', () => {
    const literal: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (typeof node === 'string') {
        if (node.includes(APP_NAME)) literal.push(path);
      } else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k);
      }
    };
    walk(en, '');
    expect(literal).toEqual([]);
    expect(t('diagnostics.app')).toBe(APP_NAME);
  });
});
