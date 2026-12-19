// Keyboard shortcuts (phase-5 §5.2, keybindings.md): every action that can take a key, with its
// keys. Change records new keys (a chord of two too) and warns about conflicts in an overlapping
// `when` scope before saving; the user's changes can also be edited as JSON, checked by zod.
import { useMemo, useState, type KeyboardEvent } from 'react';
import { Label, TextArea, TextField as AriaTextField } from 'react-aria-components';
import { commandById, commandList } from '../../shared/commands';
import { fuzzy } from '../../shared/fuzzy';
import { t } from '../../shared/i18n';
import {
  actionId,
  conflictsOf,
  inheritedWhen,
  keymapErrors,
  type KeymapError,
  MAX_STROKES,
  parseKeys,
  strokeOf,
  UserKeymapSchema,
  type Binding,
  type UserBinding,
  whenOverlap,
} from '../../shared/keymap';
import { paletteArgs } from '../../shared/palette';
import { bindingTitle, formatKeys, useKeymap } from '../keymap';
import { setSetting, useSetting } from '../stores/settings';
import { Button, Switch, TextField } from '../ui/controls';
import styles from './Settings.module.css';

type Args = Readonly<Record<string, unknown>>;

interface Action {
  id: string;
  command: string;
  args?: Args;
  title: string;
}

/** A command whose `when` can never hold isn't offered in this build (ADR-556). */
const offered = (command: string): boolean =>
  whenOverlap(commandById.get(command)?.when ?? 'always', 'always');

/** Every command that runs without further input, plus whatever is bound with args. */
function actionsOf(keymap: readonly Binding[]): Action[] {
  const out = new Map<string, Action>();
  const add = (command: string, args: Args | undefined): void => {
    const a = args && Object.keys(args).length > 0 ? args : undefined;
    const id = actionId(command, a);
    if (!out.has(id))
      out.set(id, { id, command, ...(a ? { args: a } : {}), title: bindingTitle(command, a) });
  };
  for (const def of commandList)
    if (offered(def.id)) for (const args of paletteArgs(def) ?? []) add(def.id, args);
  for (const b of keymap) if (offered(b.command)) add(b.command, b.args);
  return [...out.values()];
}

export function Shortcuts(): React.JSX.Element {
  const keymap = useKeymap();
  const user = useSetting('keys.bindings');
  const vim = useSetting('keys.vim');
  const [filter, setFilter] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const actions = useMemo(() => actionsOf(keymap), [keymap]);
  const shown = useMemo(() => {
    const q = filter.trim();
    if (q === '') return actions;
    return actions
      .map((a) => ({ a, m: fuzzy(q, a.title) }))
      .filter((x) => x.m !== null)
      .sort((x, y) => (y.m?.score ?? 0) - (x.m?.score ?? 0))
      .map((x) => x.a);
  }, [actions, filter]);

  const replace = (a: Action, entries: UserBinding[]): void => {
    setSetting('keys.bindings', [
      ...user.filter((b) => actionId(b.command, b.args) !== a.id),
      ...entries,
    ]);
  };
  const entry = (a: Action, key: string | null): UserBinding => ({
    command: a.command,
    ...(a.args ? { args: a.args as NonNullable<UserBinding['args']> } : {}),
    key,
  });

  return (
    <div className={styles.view} data-ui="shortcuts-view">
      <h1 className={styles.heading}>{t('shortcuts.title')}</h1>
      <div className={styles.row}>
        <Switch
          isSelected={vim}
          onChange={(on) => {
            setSetting('keys.vim', on);
          }}
        >
          {t('set.vim.label')}
        </Switch>
        <p className={styles.desc}>{t('set.vim.desc')}</p>
      </div>
      <div className={styles.bar}>
        <div className={styles.filter}>
          <TextField label={t('shortcuts.filter')} value={filter} onChange={setFilter} />
        </div>
        <Button
          onPress={() => {
            setJson(json === null ? JSON.stringify(user, null, 2) : null);
          }}
        >
          {t(json === null ? 'shortcuts.editJson' : 'shortcuts.closeJson')}
        </Button>
        <Button
          isDisabled={user.length === 0}
          onPress={() => {
            setSetting('keys.bindings', []);
          }}
        >
          {t('shortcuts.resetAll')}
        </Button>
      </div>
      {json !== null && (
        <JsonEditor
          initial={json}
          close={() => {
            setJson(null);
          }}
        />
      )}
      <ul className={styles.table} aria-label={t('shortcuts.title')}>
        {shown.map((a) => {
          const keys = keymap.filter((b) => actionId(b.command, b.args) === a.id);
          const changed = user.some((b) => actionId(b.command, b.args) === a.id);
          const clashes = keys.flatMap((b) => conflictsOf(b, keymap));
          return (
            <li
              key={a.id}
              className={styles.action}
              data-ui="shortcut"
              data-command={a.id}
              data-state={recording === a.id ? 'recording' : changed ? 'changed' : 'default'}
            >
              <span className={styles.actionTitle}>{a.title}</span>
              <span className={styles.keys}>
                {keys.length === 0 ? (
                  <span className={styles.none}>{t('shortcuts.none')}</span>
                ) : (
                  keys.map((b) => (
                    <kbd key={b.key} className={styles.kbd}>
                      {formatKeys(b.key)}
                    </kbd>
                  ))
                )}
                <span className={styles.buttons}>
                  <Button
                    aria-label={t('shortcuts.changeFor', { action: a.title })}
                    onPress={() => {
                      setRecording(a.id);
                    }}
                  >
                    {t('shortcuts.change')}
                  </Button>
                  {keys.length > 0 && (
                    <Button
                      aria-label={t('shortcuts.removeFor', { action: a.title })}
                      onPress={() => {
                        replace(a, [entry(a, null)]);
                      }}
                    >
                      {t('shortcuts.remove')}
                    </Button>
                  )}
                  {changed && (
                    <Button
                      aria-label={t('shortcuts.resetFor', { action: a.title })}
                      onPress={() => {
                        replace(a, []);
                      }}
                    >
                      {t('shortcuts.reset')}
                    </Button>
                  )}
                </span>
              </span>
              {clashes.length > 0 && recording !== a.id && (
                <p className={styles.warning} data-ui="shortcut-conflict">
                  {t('shortcuts.conflict', {
                    others: clashes.map((b) => bindingTitle(b.command, b.args)).join(', '),
                  })}
                </p>
              )}
              {recording === a.id && (
                <Recorder
                  action={a}
                  keymap={keymap}
                  save={(key) => {
                    replace(a, [entry(a, key)]);
                    setRecording(null);
                  }}
                  cancel={() => {
                    setRecording(null);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Records the next keys pressed: one stroke, or a chord of two. Tab and Shift+Tab still move focus
 * and Escape cancels; those three can be bound in the JSON.
 */
function Recorder({
  action,
  keymap,
  save,
  cancel,
}: {
  action: Action;
  keymap: readonly Binding[];
  save: (key: string) => void;
  cancel: () => void;
}): React.JSX.Element {
  const [strokes, setStrokes] = useState<string[]>([]);
  const keys = strokes.length > 0 ? parseKeys(strokes.join(' ')) : null;
  const others = keymap.filter((b) => actionId(b.command, b.args) !== action.id);
  const clashes = keys
    ? conflictsOf(
        { key: keys, command: action.command, when: inheritedWhen(action.command, action.args) },
        others,
      )
    : [];
  const onKeyDown = (e: KeyboardEvent): void => {
    const stroke = strokeOf(e.nativeEvent);
    if (stroke === null || stroke === 'tab' || stroke === 'shift+tab') return;
    e.preventDefault();
    e.stopPropagation();
    if (stroke === 'escape') {
      cancel();
      return;
    }
    if (parseKeys(stroke) === null) return; // a key no binding can name
    setStrokes((s) => (s.length >= MAX_STROKES ? [stroke] : [...s, stroke]));
  };
  return (
    <div className={styles.recorder}>
      <div
        role="textbox"
        aria-readonly="true"
        aria-label={t('shortcuts.press', { action: action.title })}
        tabIndex={0}
        // The recorder takes focus as it opens.
        ref={(el) => {
          el?.focus();
        }}
        className={styles.capture}
        data-ui="shortcut-recorder"
        onKeyDown={onKeyDown}
      >
        {keys ? formatKeys(keys) : t('shortcuts.pressHint')}
      </div>
      <Button
        variant="primary"
        isDisabled={keys === null}
        onPress={() => {
          if (keys) save(keys);
        }}
      >
        {t(clashes.length > 0 ? 'shortcuts.saveAnyway' : 'shortcuts.save')}
      </Button>
      <Button onPress={cancel}>{t('shortcuts.cancel')}</Button>
      {clashes.length > 0 && (
        <p className={styles.warning} role="alert" data-ui="shortcut-conflict">
          {t('shortcuts.conflict', {
            others: clashes.map((b) => bindingTitle(b.command, b.args)).join(', '),
          })}
        </p>
      )}
    </div>
  );
}

/** The user's changes as JSON: saved only when zod and the registry accept every entry. */
function JsonEditor({ initial, close }: { initial: string; close: () => void }): React.JSX.Element {
  const [text, setText] = useState(initial);
  const [errors, setErrors] = useState<KeymapError[]>([]);
  return (
    <div className={styles.row} data-ui="shortcuts-json">
      <AriaTextField value={text} onChange={setText} className={styles.number ?? ''}>
        <Label className={styles.label ?? ''}>{t('shortcuts.json')}</Label>
        <TextArea className={styles.json ?? ''} spellCheck={false} />
      </AriaTextField>
      <p className={styles.desc}>{t('shortcuts.jsonHint')}</p>
      {errors.length > 0 && (
        <ul className={styles.errors} role="alert">
          {errors.map((e) => (
            <li key={`${e.at}:${e.error}`}>
              {t(`shortcuts.error.${e.error}`, { at: e.at, command: e.command ?? '' })}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.buttons}>
        <Button
          variant="primary"
          onPress={() => {
            const problems = keymapErrors(text);
            setErrors(problems);
            if (problems.length > 0) return;
            setSetting('keys.bindings', UserKeymapSchema.parse(JSON.parse(text)));
            close();
          }}
        >
          {t('shortcuts.saveJson')}
        </Button>
        <Button onPress={close}>{t('shortcuts.cancel')}</Button>
      </div>
    </div>
  );
}
