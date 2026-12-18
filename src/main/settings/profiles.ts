// Profiles (phase-6 §6.6, ADR-430–433): named bundles of every `profile`-scope setting, one file
// each in userData/profiles (`<name>.json`, in the settings store's format). Switching rebinds
// the store's profile scope. app, library and device settings are never in a profile, so
// switching, creating, importing or exporting one never changes them.
import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_PROFILE,
  dueEntry,
  freeName,
  PROFILE_FORMAT,
  PROFILE_FILE_MAX,
  PROFILE_KIND,
  PROFILES_MAX,
  ProfileFileSchema,
  ProfileNameSchema,
  type ProfileFile,
  type ProfilesView,
} from '../../shared/profile';
import { err, ok, type Result } from '../../shared/result';
import { importedProfileSettings, profileSettings } from '../../shared/settings';
import { readCapped } from '../themes/watched';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { jsonFileBackend, type SettingsStore } from './store';

const log = logger('profiles');

export const profileFile = (dir: string, name: string): string => join(dir, `${name}.json`);

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** The profile to load at launch: the one saved as in use if its file is there, else Default. */
export async function launchProfile(dir: string, saved: unknown): Promise<string> {
  const name = ProfileNameSchema.safeParse(saved);
  if (!name.success || name.data === DEFAULT_PROFILE) return DEFAULT_PROFILE;
  return (await exists(profileFile(dir, name.data))) ? name.data : DEFAULT_PROFILE;
}

export interface ProfilesDeps {
  /** userData/profiles */
  dir: string;
  /** The profile the store was loaded with (`launchProfile`). */
  active: string;
  settings: SettingsStore;
  publish(view: ProfilesView): void;
  /** Moves a file to the OS trash (product principles: deletes are undoable). */
  trash(path: string): Promise<void>;
  /** A scheduled switch happened. */
  scheduled(name: string): void;
}

export type Profiles = ReturnType<typeof createProfiles>;

export function createProfiles(deps: ProfilesDeps) {
  const { dir, settings } = deps;
  let active = deps.active;
  const failed = (e: unknown): Result<never> => {
    log.warn('profile file failed', e);
    return err('PROFILE_WRITE', 'error.profile.write');
  };

  /** Default first, then every file whose name is a profile's, alphabetically. */
  async function names(): Promise<string[]> {
    const files = await readdir(dir).catch(() => [] as string[]);
    const found = files
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .filter((n) => n !== DEFAULT_PROFILE && ProfileNameSchema.safeParse(n).success)
      .sort((a, b) => a.localeCompare(b));
    return [DEFAULT_PROFILE, ...found].slice(0, PROFILES_MAX);
  }

  async function view(): Promise<ProfilesView> {
    return { active, names: await names() };
  }

  async function publish(): Promise<void> {
    deps.publish(await view());
  }

  async function switchTo(name: string): Promise<Result<Record<string, never>>> {
    if (name === active) return ok({});
    if (!(await names()).includes(name)) return err('PROFILE_UNKNOWN', 'error.profile.unknown');
    await settings.rebind('profile', jsonFileBackend(profileFile(dir, name)));
    active = name;
    const saved = await settings.set('profiles.active', name);
    await publish();
    return saved;
  }

  /** Saves `values` (profile settings only) as a new profile. */
  async function add(
    name: string,
    values: Record<string, unknown>,
  ): Promise<Result<Record<string, never>>> {
    if ((await names()).length >= PROFILES_MAX) return err('PROFILE_LIMIT', 'error.profile.limit');
    try {
      await jsonFileBackend(profileFile(dir, name)).save(profileSettings(values));
    } catch (e) {
      return failed(e);
    }
    return ok({});
  }

  let due: string | null | undefined;
  function tick(now: Date): void {
    const entry = dueEntry(settings.get('profiles.schedule'), now);
    const key = entry && `${entry.at} ${entry.profile}`;
    if (key === due) return;
    due = key;
    if (!entry || entry.profile === active) return;
    void switchTo(entry.profile).then((r) => {
      if (r.ok) deps.scheduled(entry.profile);
    });
  }

  return {
    view,
    switchTo,

    /** The profile in use, saved under a new name, which is then the one in use. */
    async create(name: string): Promise<Result<Record<string, never>>> {
      if (freeName(name, await names()) !== name)
        return err('PROFILE_EXISTS', 'error.profile.exists');
      const r = await add(name, settings.snapshot('profile'));
      return r.ok ? switchTo(name) : r;
    },

    /** Moves a profile's file to the trash; Default stays. In use, Default takes over first. */
    async remove(name: string): Promise<Result<Record<string, never>>> {
      if (name === DEFAULT_PROFILE) return err('PROFILE_DEFAULT', 'error.profile.default');
      if (!(await names()).includes(name)) return err('PROFILE_UNKNOWN', 'error.profile.unknown');
      if (name === active) {
        const r = await switchTo(DEFAULT_PROFILE);
        if (!r.ok) return r;
      }
      try {
        await deps.trash(profileFile(dir, name));
      } catch (e) {
        return failed(e);
      }
      const schedule = settings.stored('profiles.schedule');
      if (schedule.some((e) => e.profile === name))
        await settings.set(
          'profiles.schedule',
          schedule.filter((e) => e.profile !== name),
        );
      await publish();
      return ok({});
    },

    /**
     * A `.nusicprofile` file, read bounded and checked (ADR-430), added under its name (made
     * unique). Only the profile settings a file may set are kept, and the profile in use stays,
     * so an import changes no app-scope setting, not even which profile is in use.
     */
    async importFile(path: string): Promise<Result<{ name: string }>> {
      let text: string | null;
      try {
        text = await readCapped(path, PROFILE_FILE_MAX);
      } catch {
        return err('PROFILE_INVALID', 'error.profile.invalid');
      }
      if (text === null) return err('PROFILE_SIZE', 'error.profile.size');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return err('PROFILE_INVALID', 'error.profile.invalid');
      }
      const parsed = ProfileFileSchema.safeParse(json);
      if (!parsed.success) return err('PROFILE_INVALID', 'error.profile.invalid');
      const name = freeName(parsed.data.name, await names());
      const r = await add(name, importedProfileSettings(parsed.data.settings));
      if (!r.ok) return r;
      await publish();
      return ok({ name });
    },

    /** A profile's settings as a `.nusicprofile` file at `path` (a place the user chose). */
    async exportTo(name: string, path: string): Promise<Result<Record<string, never>>> {
      if (!(await names()).includes(name)) return err('PROFILE_UNKNOWN', 'error.profile.unknown');
      const values =
        name === active
          ? settings.snapshot('profile')
          : await jsonFileBackend(profileFile(dir, name)).load();
      const file: ProfileFile = {
        kind: PROFILE_KIND,
        format: PROFILE_FORMAT,
        name,
        settings: profileSettings(values),
      };
      try {
        await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`, 0o644);
      } catch (e) {
        return failed(e);
      }
      return ok({});
    },

    /** The schedule (ADR-432): checked now and every 30 s; a new schedule applies at once. */
    startSchedule(): void {
      tick(new Date());
      setInterval(() => {
        tick(new Date());
      }, 30_000).unref();
    },
    tick,
    settingChanged(id: string): void {
      if (id !== 'profiles.schedule' || due === undefined) return;
      due = undefined;
      tick(new Date());
    },
  };
}
