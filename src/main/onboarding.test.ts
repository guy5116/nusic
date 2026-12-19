// Where onboarding starts (ADR-511): a first run at the welcome; an existing profile never sent
// through it; the answer kept once made.
import { describe, expect, it } from 'vitest';
import { settleOnboarding } from './onboarding';
import { memoryBackend, SettingsStore } from './settings/store';

async function store(
  app: Record<string, unknown> = {},
  profile: Record<string, unknown> = {},
): Promise<SettingsStore> {
  const s = new SettingsStore({
    app: memoryBackend(app),
    profile: memoryBackend(profile),
    library: memoryBackend(),
    device: memoryBackend(),
  });
  await s.load();
  return s;
}

describe('settleOnboarding', () => {
  it('starts a fresh profile at the welcome', async () => {
    const s = await store();
    await settleOnboarding(s, false);
    expect(s.get('onboarding.step')).toBe('welcome');
  });

  it('leaves a profile with settings or a library alone', async () => {
    for (const [s, library] of [
      [await store({ 'window.titlebar': 'native' }), false],
      [await store({}, { 'appearance.theme': 'paper' }), false],
      [await store(), true],
    ] as const) {
      await settleOnboarding(s, library);
      expect(s.get('onboarding.step')).toBe('done');
    }
  });

  it('keeps the step it saved, so a quit resumes there', async () => {
    const s = await store({ 'onboarding.step': 'privacy', 'window.titlebar': 'native' });
    await settleOnboarding(s, true);
    expect(s.get('onboarding.step')).toBe('privacy');
  });
});
