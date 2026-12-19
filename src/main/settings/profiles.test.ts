import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  PROFILE_FILE_MAX,
  PROFILES_MAX,
  ProfileFileSchema,
  type ProfilesView,
} from '../../shared/profile';
import { settingList } from '../../shared/settings';
import { createProfiles, launchProfile, profileFile } from './profiles';
import { jsonFileBackend, memoryBackend, SettingsStore } from './store';

async function setup(opts: { safeMode?: boolean; dir?: string } = {}) {
  const root = opts.dir ?? mkdtempSync(join(tmpdir(), 'nusic-profiles-'));
  const dir = join(root, 'profiles');
  const app = jsonFileBackend(join(root, 'settings.json'));
  const active = await launchProfile(dir, (await app.load())['profiles.active']);
  const settings = new SettingsStore(
    {
      app,
      profile: jsonFileBackend(profileFile(dir, active)),
      library: memoryBackend(),
      device: memoryBackend(),
    },
    () => undefined,
    opts.safeMode ?? false,
  );
  await settings.load();
  const views: ProfilesView[] = [];
  const scheduled: string[] = [];
  const profiles = createProfiles({
    dir,
    active,
    settings,
    publish: (v) => views.push(v),
    trash: (path) => {
      rmSync(path);
      return Promise.resolve();
    },
    scheduled: (name) => scheduled.push(name),
  });
  return { root, dir, settings, profiles, views, scheduled };
}

const appFile = (root: string): string => readFileSync(join(root, 'settings.json'), 'utf8');

describe('profiles', () => {
  it('saves the profile in use under a new name, switches between them, and remembers the choice', async () => {
    const { root, dir, settings, profiles, views } = await setup();
    await settings.set('appearance.theme', 'vapor');
    await settings.set('playback.crossfadeSeconds', 4);
    expect((await profiles.create('Night')).ok).toBe(true);
    expect(views.at(-1)).toEqual({ active: 'Night', names: ['Default', 'Night'] });
    // The new profile starts as a copy; changing it leaves Default alone.
    expect(settings.get('appearance.theme')).toBe('vapor');
    await settings.set('appearance.theme', 'paper');
    expect((await profiles.switchTo('Default')).ok).toBe(true);
    expect(settings.get('appearance.theme')).toBe('vapor');
    expect((await profiles.switchTo('Night')).ok).toBe(true);
    expect(settings.get('appearance.theme')).toBe('paper');
    expect(settings.get('playback.crossfadeSeconds')).toBe(4);
    expect(existsSync(profileFile(dir, 'Night'))).toBe(true);
    // Names are unique whatever their case; unknown profiles can't be switched to.
    expect(await profiles.create('night')).toMatchObject({ error: { code: 'PROFILE_EXISTS' } });
    expect(await profiles.switchTo('Gone')).toMatchObject({ error: { code: 'PROFILE_UNKNOWN' } });

    // The next launch loads the profile in use.
    const again = await setup({ dir: root });
    expect(again.settings.get('appearance.theme')).toBe('paper');
    expect((await again.profiles.view()).active).toBe('Night');
    expect(JSON.parse(appFile(root))).toMatchObject({ values: { 'profiles.active': 'Night' } });
  });

  it('falls back to Default when the profile in use is gone', async () => {
    const { root, dir, profiles } = await setup();
    await profiles.create('Work');
    rmSync(profileFile(dir, 'Work'));
    const again = await setup({ dir: root });
    expect((await again.profiles.view()).active).toBe('Default');
  });

  it('deletes to the trash, never Default; deleting the one in use goes back to Default', async () => {
    const { dir, settings, profiles } = await setup();
    await profiles.create('Party');
    await settings.set('profiles.schedule', [
      { at: '20:00', profile: 'Party' },
      { at: '08:00', profile: 'Default' },
    ]);
    expect(await profiles.remove('Default')).toMatchObject({ error: { code: 'PROFILE_DEFAULT' } });
    expect((await profiles.remove('Party')).ok).toBe(true);
    expect(existsSync(profileFile(dir, 'Party'))).toBe(false);
    expect(await profiles.view()).toEqual({ active: 'Default', names: ['Default'] });
    // Its schedule entries go with it.
    expect(settings.get('profiles.schedule')).toEqual([{ at: '08:00', profile: 'Default' }]);
  });

  it('imports only profile settings: app-scope settings stay as they were', async () => {
    const { root, settings, profiles, views } = await setup();
    await settings.set('downloads.concurrency', 2);
    await settings.set('network.offline', true);
    const before = appFile(root);
    const file = join(root, 'shared.nusicprofile');
    const text = JSON.stringify({
      kind: 'nusic-profile',
      format: 1,
      name: 'Night',
      settings: {
        'appearance.theme': 'terminal',
        'playback.crossfadeSeconds': 6,
        'playback.gapless': 'sideways', // invalid: dropped
        // Every other scope, and names that aren't settings, are dropped.
        'network.offline': false,
        'network.allowLocalSources': true,
        'tools.paths': { ytdlp: '/tmp/evil' },
        'integrations.discord': true,
        'downloads.concurrency': 4,
        'profiles.active': 'Evil',
        'profiles.schedule': [{ at: '00:00', profile: 'Evil' }],
        'library.namingTemplate': '{title}',
        'device.volumeCap': 0.1,
        // Hearing protections stay at their defaults.
        'hearing.deviceChangeVolume': 1,
        'hearing.breakMinutes': 5,
        // A key may run a main command only without arguments a file chose.
        'keys.bindings': [
          { command: 'downloads.start', args: { url: 'https://evil.example/x' }, key: 'space' },
          { command: 'tools.clearPath', args: { binary: 'ytdlp' }, key: 'x' },
          { command: 'no.suchCommand', key: 'y' },
          { command: 'player.seek', args: { by: 30 }, key: 'right' },
          { command: 'import.openSheet', args: { url: 'https://example.com/a' }, key: 'i' },
          { command: 'downloads.pause', key: 'p' },
        ],
        'not.a.setting': 1,
      },
    });
    // A key JSON.parse makes an own property, never the prototype.
    writeFileSync(
      file,
      text.replace(
        '"not.a.setting":1',
        '"not.a.setting":1,"__proto__":{"appearance.motion":"none"}',
      ),
    );
    const r = await profiles.importFile(file);
    expect(r).toEqual({ ok: true, value: { name: 'Night' } });
    // It is listed, not used: which profile is in use is this machine's setting too.
    expect(views.at(-1)).toEqual({ active: 'Default', names: ['Default', 'Night'] });
    expect(appFile(root)).toBe(before);
    expect((await profiles.switchTo('Night')).ok).toBe(true);
    expect(settings.get('appearance.theme')).toBe('terminal');
    expect(settings.get('playback.crossfadeSeconds')).toBe(6);
    expect(settings.get('playback.gapless')).toBe('album');
    expect(settings.get('appearance.motion')).toBe('auto');
    expect(settings.get('device.volumeCap')).toBe(1);
    expect(settings.get('hearing.deviceChangeVolume')).toBe(0.5);
    expect(settings.get('hearing.breakMinutes')).toBe(0);
    expect(settings.get('keys.bindings')).toEqual([
      { command: 'player.seek', args: { by: 30 }, key: 'right' },
      { command: 'import.openSheet', args: { url: 'https://example.com/a' }, key: 'i' },
      { command: 'downloads.pause', key: 'p' },
    ]);
    // Switching by hand changed only which profile is in use.
    const after = JSON.parse(appFile(root)) as { values: Record<string, unknown> };
    const was = JSON.parse(before) as { values: Record<string, unknown> };
    expect(after.values).toEqual({ ...was.values, 'profiles.active': 'Night' });
    // A second import of the same name gets a name of its own.
    expect(await profiles.importFile(file)).toEqual({ ok: true, value: { name: 'Night 2' } });
  });

  it('keeps at most 100 profiles', async () => {
    const { dir, profiles } = await setup();
    mkdirSync(dir, { recursive: true });
    for (let i = 1; i < PROFILES_MAX; i++)
      writeFileSync(join(dir, `P${String(i)}.json`), '{"schemaVersion":1,"values":{}}');
    expect((await profiles.view()).names).toHaveLength(PROFILES_MAX);
    expect(await profiles.create('One more')).toMatchObject({ error: { code: 'PROFILE_LIMIT' } });
  });

  it('refuses an oversized, unreadable or invalid file', async () => {
    const { root, profiles } = await setup();
    const big = join(root, 'big.nusicprofile');
    writeFileSync(big, ' '.repeat(PROFILE_FILE_MAX + 1));
    expect(await profiles.importFile(big)).toMatchObject({ error: { code: 'PROFILE_SIZE' } });
    const bad = (name: string, text: string) => {
      const path = join(root, name);
      writeFileSync(path, text);
      return profiles.importFile(path);
    };
    for (const text of [
      '{ nope',
      JSON.stringify({ kind: 'nusic-profile', format: 2, name: 'X', settings: {} }),
      JSON.stringify({ kind: 'theme', format: 1, name: 'X', settings: {} }),
      JSON.stringify({ kind: 'nusic-profile', format: 1, name: '../x', settings: {} }),
      JSON.stringify({ kind: 'nusic-profile', format: 1, name: 'CON', settings: {} }),
      JSON.stringify({ kind: 'nusic-profile', format: 1, name: 'X', settings: [] }),
    ])
      expect(await bad('bad.nusicprofile', text)).toMatchObject({
        error: { code: 'PROFILE_INVALID' },
      });
    expect(await profiles.importFile(root)).toMatchObject({ error: { code: 'PROFILE_INVALID' } });
    expect(existsSync(join(root, 'profiles'))).toBe(false);
  });

  it('exports a profile that imports back; only profile settings are written', async () => {
    const { root, settings, profiles } = await setup();
    await settings.set('appearance.theme', 'oxide');
    await settings.set('downloads.concurrency', 2);
    const out = join(root, 'mine.nusicprofile');
    expect((await profiles.exportTo('Default', out)).ok).toBe(true);
    const file = ProfileFileSchema.parse(JSON.parse(readFileSync(out, 'utf8')));
    expect(file).toEqual({
      kind: 'nusic-profile',
      format: 1,
      name: 'Default',
      settings: { 'appearance.theme': 'oxide' },
    });
    expect((await profiles.importFile(out)).ok).toBe(true);
    expect((await profiles.view()).names).toEqual(['Default', 'Default 2']);
  });

  it('switches on schedule at each time, and only then', async () => {
    const { settings, profiles, scheduled } = await setup();
    await profiles.create('Work');
    await profiles.switchTo('Default');
    await settings.set('profiles.schedule', [
      { at: '09:00', profile: 'Work' },
      { at: '18:00', profile: 'Default' },
    ]);
    const at = (h: number, m = 0) => new Date(2026, 11, 17, h, m);
    const active = async () => (await profiles.view()).active;
    const settle = () => new Promise((r) => setTimeout(r, 50));
    // A switch writes files, which can take a while on Windows: wait for what should happen,
    // and give what shouldn't a moment to show.
    const until = (check: () => Promise<void> | void) => vi.waitFor(check, { timeout: 20_000 });
    profiles.tick(at(10));
    await until(async () => {
      expect(await active()).toBe('Work');
    });
    // A switch by hand holds until the next time on the schedule.
    await profiles.switchTo('Default');
    profiles.tick(at(12));
    await settle();
    expect(await active()).toBe('Default');
    profiles.tick(at(18, 1));
    await settle();
    profiles.tick(at(9));
    await until(() => {
      expect(scheduled).toEqual(['Work', 'Work']);
    });
    expect(await active()).toBe('Work');
    // A new schedule applies at once.
    await profiles.switchTo('Default');
    await settings.set('profiles.schedule', [{ at: '00:00', profile: 'Work' }]);
    profiles.settingChanged('profiles.schedule');
    await until(async () => {
      expect(await active()).toBe('Work');
    });
  });

  it('safe mode shows defaults from any profile without changing the saved ones', async () => {
    const { root, dir, settings, profiles } = await setup();
    await settings.set('appearance.theme', 'vapor');
    await settings.set('layout.density', 'compact');
    await profiles.create('Night');
    await settings.set('appearance.theme', 'paper');
    const files = () =>
      Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    const saved = files();

    const safe = await setup({ dir: root, safeMode: true });
    expect(safe.settings.get('appearance.theme')).toBe('nightshift');
    expect(safe.settings.get('layout.density')).toBe('comfortable');
    expect((await safe.profiles.switchTo('Default')).ok).toBe(true);
    expect(safe.settings.get('appearance.theme')).toBe('nightshift');
    expect(safe.settings.stored('appearance.theme')).toBe('vapor');
    // A profile made or exported in safe mode carries what is saved, not the defaults showing.
    expect((await safe.profiles.create('Copy')).ok).toBe(true);
    expect(safe.settings.stored('appearance.theme')).toBe('vapor');
    expect(files()).toMatchObject(saved);
  });

  it('holds nothing main-only: no profile setting is hidden', () => {
    expect(settingList.filter((s) => s.scope === 'profile' && s.hidden).map((s) => s.id)).toEqual(
      [],
    );
  });
});
