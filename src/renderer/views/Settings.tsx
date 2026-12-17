// Settings, generated from the registry (architecture.md §6). The smallest version the palette
// needs to jump to a setting (ADR-327); 6.6 adds search, reset, import and export. `focus` is the
// setting the palette chose: it is scrolled to and its control takes focus.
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
import { hasKey, t } from '../../shared/i18n';
import { discordAvailable } from '../../shared/integrations';
import { settingList, type Setting } from '../../shared/settings';
import { runCommand } from '../commands';
import { useSettings } from '../stores/settings';
import { Button, Choice, Switch, TextField } from '../ui/controls';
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
};

/** Switches this build can't offer, and why: Discord until it has an application ID (ADR-360). */
const UNAVAILABLE: Readonly<Record<string, string>> = discordAvailable()
  ? {}
  : { 'integrations.discord': 'settings.discordUnavailable' };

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

function Control({ def }: { def: Setting }): React.JSX.Element {
  const value = useSettings((s) => (s as Record<string, unknown>)[def.id]);
  const label = t(def.labelKey);
  const desc = t(def.descriptionKey);
  const schema: z.ZodType = def.schema;
  if (def.id === 'layout.sidebarItems') return <SidebarItemsSetting />;
  if (def.id === 'appearance.fontUi' || def.id === 'appearance.fontDisplay')
    return <FontSetting key={String(value)} def={def} value={String(value)} />;
  if (schema instanceof z.ZodBoolean) {
    const unavailable = UNAVAILABLE[def.id];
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
        {(def.id === 'window.titlebar' || def.id === 'window.backdrop') && (
          <RestartNotice id={def.id} />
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

export function Settings({ focus }: { focus?: string }): React.JSX.Element {
  const shown = settingList.filter((s) => !('hidden' in s && s.hidden));
  const categories = [...new Set(shown.map((s) => s.category))];
  const view = useRef<HTMLDivElement>(null);
  // The setting the palette chose: scrolled into view, its control focused.
  useEffect(() => {
    if (!focus) return;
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
      {categories.map((c) => (
        <section key={c} className={styles.section} aria-labelledby={`settings-${c}`}>
          <h2 id={`settings-${c}`} className={styles.sectionTitle}>
            {hasKey(`settings.category.${c}`) ? t(`settings.category.${c}`) : c}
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
              </div>
            ))}
        </section>
      ))}
    </div>
  );
}
