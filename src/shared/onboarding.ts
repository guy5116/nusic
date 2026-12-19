// First-run onboarding (phase-7 §7.6, ADR-510). Its place is the `onboarding.step` setting, so a
// quit resumes where the user was; `done` means closed.

export const ONBOARDING_STEPS = [
  'welcome',
  'folders',
  'tools',
  'privacy',
  'theme',
  'legal',
  'ready',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * What the privacy step asks about (security.md §9): each sends something off the device, and
 * each setting stays off until the user turns it on (ADR-512).
 */
export const PRIVACY_CHOICES = [
  'downloads.musicbrainz',
  'lyrics.online',
  'downloads.sponsorblock',
  'import.search',
  'scrobble.listenbrainz',
  'scrobble.lastfm',
  'updates.check',
] as const;
