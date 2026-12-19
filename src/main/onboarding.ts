// Where first-run onboarding starts (phase-7 §7.6, ADR-511), decided once per profile. A first run
// starts at the welcome; a profile that already has settings or a library is never sent through
// it unasked. The answer is saved either way, so a later launch with settings of its own keeps it.
import type { SettingsStore } from './settings/store';

export async function settleOnboarding(
  settings: SettingsStore,
  hasLibrary: boolean,
): Promise<void> {
  const app = settings.snapshot('app');
  if ('onboarding.step' in app) return;
  const existing =
    hasLibrary ||
    Object.keys(app).length > 0 ||
    Object.keys(settings.snapshot('profile')).length > 0;
  await settings.set('onboarding.step', existing ? 'done' : 'welcome');
}
