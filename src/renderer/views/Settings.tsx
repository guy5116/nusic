// Settings, generated from the registry (architecture.md §6, ADR-327, ADR-434): the profile in
// use with its import and export, a search, and each setting with "changed from default" and a
// reset. `focus` is the setting the palette chose: it is scrolled to and its control takes focus.
import { XIcon } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Button as AriaButton,
  Group,
  Input,
  Label,
  NumberField,
  Text,
} from 'react-aria-components';
import { Link } from 'wouter';
import { z } from 'zod';
import type { CommandId } from '../../shared/commands';
import { contains } from '../../shared/fuzzy';
import { hasKey, t } from '../../shared/i18n';
import { discordAvailable } from '../../shared/integrations';
import { MILKDROP_PRESETS } from '../../shared/layout';
import {
  ClockTimeSchema,
  DEFAULT_PROFILE,
  profileLabel,
  ScheduleSchema,
  type ScheduleEntry,
} from '../../shared/profile';
import { settingList, type Setting } from '../../shared/settings';
import { runCommand } from '../commands';
import { useProfiles } from '../stores/profiles';
import { setSetting, useSetting, useSettings } from '../stores/settings';
import { Button, Choice, Select, Switch, TextField } from '../ui/controls';
import { RestartNotice, SidebarItemsSetting, useInstalledFamilies } from './LayoutSettings';
import styles from './Settings.module.css';

const save = (id: string, value: unknown): void => {
  void window.nusic.settings.set({ id, value });
};
const valueLabel = (v: unknown): string => {
  const s = String(v);
  return hasKey(`settings.value.${s}`) ? t(`settings.value.${s}`) : s;
};

/** Settings edited in a view of their own: its route and the link's text. */
const OWN_VIEWS: Readonly<Record<string, readonly [string, string]>> = {
  'keys.bindings': ['/shortcuts', 'settings.openShortcuts'],
  'output.device': ['/sound', 'settings.openSound'],
  'device.eqPreset': ['/sound', 'settings.openSound'],
  'sync.playlists': ['/sync', 'settings.openSync'],
  'remote.address': ['/remote', 'settings.openRemote'],
};

/**
 * What this build can't offer, and why: Discord until it has an application ID (ADR-360), and
 * Milkdrop while no preset ships (ADR-556). A switch is disabled; a choice lacks the option.
 */
const UNAVAILABLE: Readonly<Record<string, string>> = {
  ...(discordAvailable() ? {} : { 'integrations.discord': 'settings.discordUnavailable' }),
  ...(MILKDROP_PRESETS > 0
    ? {}
    : {
        'visualizer.stage': 'settings.milkdropUnavailable',
        'visualizer.bar': 'settings.milkdropUnavailable',
      }),
};

/** A command offered beside a setting, and its button's text. */
const ACTIONS: Readonly<Record<string, readonly [CommandId, string]>> = {
  'integrations.nowPlayingFile': ['integrations.chooseNowPlayingFolder', 'settings.chooseFolder'],
};

/** Literal choices of an enum or a union of literals; null for anything else. */
function choicesOf(schema: z.ZodType): readonly (string | number)[] | null {
  if (schema instanceof z.ZodEnum) return schema.options;
  if (schema instanceof z.ZodUnion && schema.options.every((o) => o instanceof z.ZodLiteral))
    return schema.options
      .map((o) => o.value)
      .filter((v) => typeof v === 'string' || typeof v === 'number');
  return null;
}

/** `again`: the setting's second row, under Performance; its live notices stay in the first. */
function Control({ def, again = false }: { def: Setting; again?: boolean }): React.JSX.Element {
  const value = useSettings((s) => (s as Record<string, unknown>)[def.id]);
  const label = t(def.labelKey);
  const desc = t(def.descriptionKey);
  const schema: z.ZodType = def.schema;
  if (def.id === 'layout.sidebarItems') return <SidebarItemsSetting />;
  if (def.id === 'profiles.schedule') return <ScheduleSetting />;
  // The skin is a file main imports (ADR-496): its button, never a field for the ID.
  if (def.id === 'appearance.classicSkin')
    return (
      <>
        <p className={styles.label}>{label}</p>
        <p className={styles.desc}>{desc}</p>
        <p className={styles.desc}>{t(value === null ? 'skin.none' : 'skin.imported')}</p>
        <div>
          <Button
            onPress={() => {
              runCommand('skin.import', {});
            }}
          >
            {t('skin.import')}
          </Button>
        </div>
      </>
    );
  // Where onboarding is is not a choice to make here; running it again is (ADR-511).
  if (def.id === 'onboarding.step')
    return (
      <>
        <p className={styles.label}>{label}</p>
        <p className={styles.desc}>{desc}</p>
        <div>
          <Button
            onPress={() => {
              runCommand('onboarding.open', {});
            }}
          >
            {t('set.onboarding.run')}
          </Button>
        </div>
      </>
    );
  if (def.id === 'appearance.fontUi' || def.id === 'appearance.fontDisplay')
    return <FontSetting key={String(value)} def={def} value={String(value)} />;
  const unavailable = UNAVAILABLE[def.id];
  if (schema instanceof z.ZodBoolean) {
    const action = ACTIONS[def.id];
    return (
      <>
        <Switch
          isSelected={value === true && unavailable === undefined}
          isDisabled={unavailable !== undefined}
          onChange={(on) => {
            save(def.id, on);
          }}
        >
          {label}
        </Switch>
        <p className={styles.desc}>{desc}</p>
        {unavailable !== undefined && (
          <p className={styles.unavailable} role="note" data-ui="setting-unavailable">
            {t(unavailable)}
          </p>
        )}
        {action && (
          <div>
            <Button
              onPress={() => {
                runCommand(action[0], {});
              }}
            >
              {t(action[1])}
            </Button>
          </div>
        )}
      </>
    );
  }
  const choices = choicesOf(schema);
  if (choices)
    return (
      <>
        <Choice
          label={label}
          description={desc}
          value={String(value)}
          options={choices.map((c) => ({ value: String(c), label: valueLabel(c) }))}
          onChange={(v) => {
            save(
              def.id,
              choices.find((c) => String(c) === v),
            );
          }}
        />
        {!again && (def.id === 'window.titlebar' || def.id === 'window.backdrop') && (
          <RestartNotice id={def.id} />
        )}
        {unavailable !== undefined && (
          <p className={styles.unavailable} role="note" data-ui="setting-unavailable">
            {t(unavailable)}
          </p>
        )}
      </>
    );
  if (schema instanceof z.ZodNumber) {
    const min = schema.minValue ?? undefined;
    const max = schema.maxValue ?? undefined;
    const step = schema.format?.includes('int') ? 1 : (max ?? 1) - (min ?? 0) <= 1 ? 0.05 : 0.5;
    return (
      <NumberField
        className={styles.number ?? ''}
        value={typeof value === 'number' ? value : 0}
        {...(min === undefined ? {} : { minValue: min })}
        {...(max === undefined ? {} : { maxValue: max })}
        step={step}
        onChange={(v) => {
          if (Number.isFinite(v)) save(def.id, v);
        }}
      >
        <Label className={styles.label ?? ''}>{label}</Label>
        <Group className={styles.group ?? ''}>
          <AriaButton slot="decrement" className={styles.step ?? ''}>
            −
          </AriaButton>
          <Input className={styles.input ?? ''} />
          <AriaButton slot="increment" className={styles.step ?? ''}>
            +
          </AriaButton>
        </Group>
        <Text slot="description" className={styles.desc ?? ''}>
          {desc}
        </Text>
      </NumberField>
    );
  }
  // Keyed by the saved value, so a change from elsewhere replaces the draft.
  if (schema instanceof z.ZodString)
    return <TextSetting key={String(value)} def={def} value={String(value)} />;
  // Lists and records have their own editors.
  return (
    <>
      <p className={styles.label}>{label}</p>
      <p className={styles.desc}>
        {desc}{' '}
        {def.id in OWN_VIEWS ? (
          <Link href={OWN_VIEWS[def.id]?.[0] ?? '/'} className={styles.link}>
            {t(OWN_VIEWS[def.id]?.[1] ?? '')}
          </Link>
        ) : (
          t('settings.ownView')
        )}
      </p>
    </>
  );
}

/**
 * An installed font's family (phase-6 §6.5): the field suggests the families installed, and
 * takes any name the setting's schema allows. The name is data: the engine quotes it (ADR-424).
 */
function FontSetting({ def, value }: { def: Setting; value: string }): React.JSX.Element {
  const families = useInstalledFamilies();
  const list = useId();
  return (
    <>
      <TextSetting def={def} value={value} list={list} />
      <datalist id={list} data-ui="font-list" data-state={families.length > 0 ? 'ready' : 'empty'}>
        {families.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
    </>
  );
}

/** A text setting: saved on Enter or when the field loses focus, if the registry accepts it. */
function TextSetting({
  def,
  value,
  list,
}: {
  def: Setting;
  value: string;
  /** A datalist of suggestions. */
  list?: string;
}): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  const valid = def.schema.safeParse(draft).success;
  const commit = (): void => {
    if (valid && draft !== value) save(def.id, draft);
  };
  return (
    <>
      <TextField
        label={t(def.labelKey)}
        value={draft}
        onChange={setDraft}
        {...(list === undefined ? {} : { list })}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
        isInvalid={!valid}
      />
      <p className={styles.desc}>{valid ? t(def.descriptionKey) : t('error.setting.invalid')}</p>
    </>
  );
}

/** The profile in use, switched, saved as new, deleted, imported or exported (phase-6 §6.6). */
function ProfileBar(): React.JSX.Element {
  const { active, names } = useProfiles();
  return (
    <section
      className={styles.profiles}
      data-ui="profiles"
      data-state={active === DEFAULT_PROFILE ? 'default' : 'named'}
    >
      <div className={styles.profileRow}>
        <Select
          label={t('profiles.label')}
          value={active}
          options={names.map((n) => ({ value: n, label: profileLabel(n) }))}
          onChange={(name) => {
            runCommand('profile.switch', { name });
          }}
        />
        <div className={styles.buttons}>
          <Button
            onPress={() => {
              runCommand('profile.new', {});
            }}
          >
            {t('profiles.new')}
          </Button>
          <Button
            isDisabled={active === DEFAULT_PROFILE}
            onPress={() => {
              runCommand('profile.delete', {});
            }}
          >
            {t('profiles.delete')}
          </Button>
          <Button
            onPress={() => {
              runCommand('profile.import', {});
            }}
          >
            {t('profiles.import')}
          </Button>
          <Button
            onPress={() => {
              runCommand('profile.export', {});
            }}
          >
            {t('profiles.export')}
          </Button>
        </div>
      </div>
      <p className={styles.desc}>{t('profiles.desc')}</p>
    </section>
  );
}

/** The schedule: each day at a time, a profile (ADR-432). */
function ScheduleSetting(): React.JSX.Element {
  const schedule = useSetting('profiles.schedule');
  const { active, names } = useProfiles();
  const label = useId();
  const save = (next: ScheduleEntry[]): void => {
    if (ScheduleSchema.safeParse(next).success) setSetting('profiles.schedule', next);
  };
  return (
    <>
      <p id={label} className={styles.label}>
        {t('set.profileSchedule.label')}
      </p>
      <ul
        className={styles.schedule}
        aria-labelledby={label}
        data-ui="profile-schedule"
        data-state={schedule.length > 0 ? 'set' : 'empty'}
      >
        {schedule.map((entry, i) => (
          // Entries have no ID; one is edited in place, so its index is its key.
          <li key={i} className={styles.scheduleRow}>
            <TextField
              type="time"
              label={t('profiles.schedule.time')}
              labelHidden
              value={entry.at}
              onChange={(at) => {
                if (ClockTimeSchema.safeParse(at).success) save(schedule.with(i, { ...entry, at }));
              }}
            />
            <Select
              label={t('profiles.schedule.profile')}
              labelHidden
              value={entry.profile}
              options={[...new Set([...names, entry.profile])].map((n) => ({
                value: n,
                label: profileLabel(n),
              }))}
              onChange={(profile) => {
                save(schedule.with(i, { ...entry, profile }));
              }}
            />
            <Button
              variant="icon"
              aria-label={t('profiles.schedule.remove', { time: entry.at })}
              onPress={() => {
                save(schedule.toSpliced(i, 1));
              }}
            >
              <XIcon />
            </Button>
          </li>
        ))}
      </ul>
      <div>
        <Button
          isDisabled={schedule.length >= 24}
          onPress={() => {
            save([...schedule, { at: '09:00', profile: active }]);
          }}
        >
          {t('profiles.schedule.add')}
        </Button>
      </div>
      <p className={styles.desc}>{t('set.profileSchedule.desc')}</p>
    </>
  );
}

/** Values compared as saved: settings are JSON. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** "Changed from default", and a reset, on a setting whose value isn't its default. */
function Changed({ def }: { def: Setting }): React.JSX.Element | null {
  const value = useSettings((s) => (s as Record<string, unknown>)[def.id]);
  if (same(value, def.default)) return null;
  return (
    <div className={styles.changed} data-ui="setting-changed">
      <span>{t('settings.changed')}</span>
      <Button
        aria-label={t('settings.resetNamed', { name: t(def.labelKey) })}
        onPress={() => {
          void window.nusic.settings.reset({ id: def.id });
        }}
      >
        {t('settings.reset')}
      </Button>
    </div>
  );
}

const categoryLabel = (c: string): string =>
  hasKey(`settings.category.${c}`) ? t(`settings.category.${c}`) : c;

export function Settings({ focus }: { focus?: string }): React.JSX.Element {
  const [query, setQuery] = useState('');
  // A jump from the palette shows its setting, whatever the search said.
  const [jumped, setJumped] = useState(focus);
  if (focus !== jumped) {
    setJumped(focus);
    setQuery('');
  }
  const shown = settingList
    .filter((s) => !('hidden' in s && s.hidden) && !('unlisted' in s && s.unlisted))
    .filter(
      (s) =>
        query.trim() === '' ||
        contains(query, `${t(s.labelKey)} ${t(s.descriptionKey)} ${categoryLabel(s.category)}`),
    );
  const categories = [...new Set(shown.map((s) => s.category))];
  // Performance (ADR-560): settings from every section that make the app lighter, each described
  // by what turning it off saves. The same setting, so either control changes both.
  const lighter = settingList
    .filter((s) => s.performanceKey !== undefined && !('hidden' in s && s.hidden))
    .filter(
      (s) =>
        query.trim() === '' ||
        contains(
          query,
          `${t(s.labelKey)} ${t(s.performanceKey ?? '')} ${categoryLabel('performance')}`,
        ),
    );
  const view = useRef<HTMLDivElement>(null);
  // The setting the palette chose: scrolled into view, its control focused.
  useEffect(() => {
    if (!focus) return;
    // `settings/performance`: the section itself (the palette's Go to Performance).
    if (focus === 'performance') {
      view.current
        ?.querySelector('[data-ui="settings-performance"]')
        ?.scrollIntoView({ block: 'start' });
      return;
    }
    const row = view.current?.querySelector<HTMLElement>(`[data-setting="${CSS.escape(focus)}"]`);
    row?.scrollIntoView({ block: 'center' });
    // A field before its buttons: a number field's steppers come first and take no focus.
    (
      row?.querySelector<HTMLElement>('input, textarea') ??
      row?.querySelector<HTMLElement>('button, [tabindex="0"]')
    )?.focus();
  }, [focus]);
  return (
    <div ref={view} className={styles.view} data-ui="settings-view">
      <h1 className={styles.heading}>{t('settings.title')}</h1>
      <ProfileBar />
      <div
        className={styles.search}
        data-ui="settings-search"
        data-state={query.trim() === '' ? 'idle' : 'searching'}
      >
        <TextField
          type="search"
          label={t('settings.search')}
          labelHidden
          placeholder={t('settings.search')}
          value={query}
          onChange={setQuery}
        />
      </div>
      {categories.length === 0 && lighter.length === 0 && (
        <p className={styles.desc} role="status" data-ui="settings-empty">
          {t('settings.noMatch', { query: query.trim() })}
        </p>
      )}
      {categories.map((c) => (
        <section key={c} className={styles.section} aria-labelledby={`settings-${c}`}>
          <h2 id={`settings-${c}`} className={styles.sectionTitle}>
            {categoryLabel(c)}
          </h2>
          {shown
            .filter((s) => s.category === c)
            .map((s) => (
              <div
                key={s.id}
                className={styles.row}
                data-ui="setting"
                data-setting={s.id}
                data-state={s.id === focus ? 'target' : 'idle'}
              >
                <Control def={s} />
                <Changed def={s} />
              </div>
            ))}
        </section>
      ))}
      {lighter.length > 0 && (
        <section
          className={styles.section}
          aria-labelledby="settings-performance"
          data-ui="settings-performance"
        >
          <h2 id="settings-performance" className={styles.sectionTitle}>
            {categoryLabel('performance')}
          </h2>
          <p className={styles.desc}>{t('settings.performanceIntro')}</p>
          {lighter.map((s) => (
            <div
              key={s.id}
              className={styles.row}
              data-ui="setting"
              data-performance={s.id}
              data-state="idle"
            >
              <Control def={{ ...s, descriptionKey: s.performanceKey ?? s.descriptionKey }} again />
              <Changed def={s} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
