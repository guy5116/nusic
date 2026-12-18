// Profiles (phase-6 §6.6, ADR-430): every `profile`-scope setting under a name, switched as one.
// The exchange format lives here, in one schema, for export and import and for backups (5.7).
// What a profile may hold (its settings, each checked by its own schema) is `profileSettings` in
// settings.ts, which imports this file.
import { z } from 'zod';
import { t } from './i18n';
import { sanitizeComponent } from './sanitize';

/** The profile every install has; its file is `userData/profiles/Default.json`. */
export const DEFAULT_PROFILE = 'Default';
export const PROFILE_NAME_MAX = 40;
/** Profiles listed; a folder with more lists the first ones. */
export const PROFILES_MAX = 100;
/** An imported profile file's most bytes; the keymap and per-view panels are its largest values. */
export const PROFILE_FILE_MAX = 1024 * 1024;
export const PROFILE_FORMAT = 1;
export const PROFILE_KIND = 'nusic-profile';

/**
 * A profile's name, which is also its file's name: one that the path sanitizer leaves as it is,
 * so never a separator, a Windows device name, a leading dot or a trailing space.
 */
export const ProfileNameSchema = z
  .string()
  .min(1)
  .max(PROFILE_NAME_MAX)
  .refine((n) => n.isWellFormed() && sanitizeComponent(n) === n);

/** Local time of day, "HH:MM". */
export const ClockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Each day at `at`, the profile in use becomes `profile` (one that no longer exists is skipped). */
export const ScheduleEntrySchema = z.strictObject({
  at: ClockTimeSchema,
  profile: ProfileNameSchema,
});
export type ScheduleEntry = z.infer<typeof ScheduleEntrySchema>;
export const ScheduleSchema = z.array(ScheduleEntrySchema).max(24);

/**
 * An exported profile (`.nusicprofile`). Only `settings` entries that name a `profile`-scope
 * setting and pass its schema are ever used; anything else in the file is dropped.
 */
export const ProfileFileSchema = z.object({
  kind: z.literal(PROFILE_KIND),
  format: z.literal(PROFILE_FORMAT),
  name: ProfileNameSchema,
  settings: z.record(z.string().max(100), z.unknown()),
});
export type ProfileFile = z.infer<typeof ProfileFileSchema>;

/** The profiles there are and the one in use, as windows see them. */
export const ProfilesViewSchema = z.object({
  active: ProfileNameSchema,
  names: z.array(ProfileNameSchema).min(1).max(PROFILES_MAX),
});
export type ProfilesView = z.infer<typeof ProfilesViewSchema>;

const minutes = (at: string): number => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));

/**
 * The schedule entry in effect at `now`: the latest at or before it today, else the last one of
 * yesterday. Null for an empty schedule.
 */
export function dueEntry(schedule: readonly ScheduleEntry[], now: Date): ScheduleEntry | null {
  const sorted = schedule.toSorted((a, b) => minutes(a.at) - minutes(b.at));
  const at = now.getHours() * 60 + now.getMinutes();
  return sorted.findLast((e) => minutes(e.at) <= at) ?? sorted.at(-1) ?? null;
}

/** The name shown for a profile: the default one's is translated. */
export const profileLabel = (name: string): string =>
  name === DEFAULT_PROFILE ? t('profiles.defaultName') : name;

/** A name not yet taken, case aside (Windows and macOS file names ignore case): `Night 2`, … */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const suffix = ` ${String(i)}`;
    // Shortened by whole code points, so an emoji is never cut in half.
    const stem = Array.from(name);
    while (stem.join('').length + suffix.length > PROFILE_NAME_MAX) stem.pop();
    const candidate = `${stem.join('').trimEnd()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
