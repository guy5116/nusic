// Backups (phase-5 §5.7): the settings file (all settings, or a profile's) and the full app-data
// archive. Every file read back is zod-checked and size-capped first (ADR-370).
import { z } from 'zod';
import { APP_SLUG } from './constants';

/** A settings file is a few KB; anything this large isn't one. */
export const SETTINGS_FILE_MAX = 1024 * 1024;
/** An archive holds the library database whole; the zip writer has no zip64 and builds in memory. */
export const BACKUP_ARCHIVE_MAX = 2 * 1024 ** 3;
export const BACKUP_THEMES_MAX = 500;

export const SETTINGS_FORMAT = `${APP_SLUG}-settings`;
export const BACKUP_FORMAT = `${APP_SLUG}-backup`;

/** The scopes a settings file carries. Device settings stay with the device (ADR-370). */
export const FILE_SCOPES = ['app', 'profile', 'library'] as const;
export type FileScope = (typeof FILE_SCOPES)[number];

const values = z
  .record(z.string().max(100), z.unknown())
  .refine((v) => Object.keys(v).length <= 1000);

export const SettingsFileSchema = z
  .object({
    format: z.literal(SETTINGS_FORMAT),
    version: z.literal(1),
    /** `profile`: the profile-scope settings only (phase-6 §6.6 names profiles; ADR-370). */
    kind: z.enum(['settings', 'profile']),
    exportedAt: z.number().int().nonnegative(),
    appVersion: z.string().max(50),
    values: z.object({ app: values, profile: values, library: values }).partial().strict(),
  })
  .strict();
export type SettingsFile = z.output<typeof SettingsFileSchema>;

/** backup.json, the archive's first entry: what it is and what it holds. */
export const BackupMetaSchema = z
  .object({
    format: z.literal(BACKUP_FORMAT),
    version: z.literal(1),
    createdAt: z.number().int().nonnegative(),
    appVersion: z.string().max(50),
    schemaVersion: z.number().int().nonnegative(),
  })
  .strict();
export type BackupMeta = z.output<typeof BackupMetaSchema>;
