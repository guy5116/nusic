// The theme editor (phase-6 §6.2, ADR-393): a panel beside the app, which shows the draft live.
// Tokens are edited as text or, for colors, with lightness, chroma and hue sliders; the contrast
// checker flags pairs that are hard to read as they happen; the inspector names the tokens that
// style whatever is clicked next.
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CursorClickIcon,
  DotsThreeIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import { formatOklch, parseColor } from '../../shared/theme/color';
import {
  checkContrast,
  THEME_TOKENS,
  type ContrastFailure,
  type ThemeToken,
} from '../../shared/theme/theme';
import { runCommand } from '../commands';
import { showNotice } from '../stores/notices';
import { themeName, useThemes } from '../stores/themes';
import {
  closeEditor,
  draftTokens,
  generate,
  isDirty,
  redo,
  revert,
  save,
  setName,
  setScheme,
  setToken,
  undo,
  useEditor,
  type EditProblem,
} from '../theme/editor';
import { tokensFor } from '../theme/inspect';
import { Button, Choice, MenuButton, MenuItem, Slider, TextField } from '../ui/controls';
import styles from './ThemeEditor.module.css';

const TOKENS = Object.keys(THEME_TOKENS) as ThemeToken[];

/** The editor's sections: colors, then type, shape and depth, motion. */
const GROUPS: readonly [key: string, test: (name: ThemeToken) => boolean][] = [
  ['color', (n) => THEME_TOKENS[n] === 'color'],
  ['type', (n) => /^--(font|icon-size|tracking|line-height|numerals)/.test(n)],
  ['motion', (n) => /^--(dur|ease)/.test(n)],
  ['shape', () => true],
];
const groupOf = (name: ThemeToken): string => GROUPS.find(([, test]) => test(name))?.[0] ?? 'shape';

/** Failures listed before "and N more". */
const LISTED = 6;

export function ThemeEditor(): React.JSX.Element | null {
  const s = useEditor();
  const all = useThemes((x) => x.all);
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<{ ui: string; tokens: ThemeToken[] } | null>(null);
  const [selected, setSelected] = useState<ThemeToken | null>(null);
  const panel = useRef<HTMLElement>(null);
  const { draft, scheme } = s;
  const tokens = useMemo(
    () => (draft ? draftTokens(draft, scheme, all) : {}),
    [draft, scheme, all],
  );
  const failures = useMemo(() => checkContrast(tokens), [tokens]);
  const failing = useMemo(() => new Set(failures.flatMap((f) => [f.fg, f.bg])), [failures]);

  useInspector(
    inspecting,
    panel,
    (el) => {
      setInspecting(false);
      const ui = el.closest('[data-ui]')?.getAttribute('data-ui') ?? el.tagName.toLowerCase();
      setInspected({ ui, tokens: tokensFor(el) });
    },
    () => {
      setInspecting(false);
    },
  );

  if (!s.open || !draft) return null;
  const schemes = (['dark', 'light'] as const).filter((x) => draft[x] !== undefined);
  const dirty = isDirty(s);
  const own = (name: ThemeToken): boolean => draft[scheme]?.tokens?.[name] !== undefined;
  return (
    <aside
      ref={panel}
      className={styles.panel}
      data-ui="theme-editor"
      data-state={dirty ? 'changed' : 'saved'}
      aria-labelledby="theme-editor-title"
    >
      <header className={styles.header}>
        <h2 id="theme-editor-title" className={styles.title}>
          {t('themeEditor.title')}
        </h2>
        <Button
          variant="icon"
          aria-label={t('cmd.theme.undo')}
          isDisabled={s.past.length === 0}
          onPress={undo}
        >
          <ArrowCounterClockwiseIcon />
        </Button>
        <Button
          variant="icon"
          aria-label={t('cmd.theme.redo')}
          isDisabled={s.future.length === 0}
          onPress={redo}
        >
          <ArrowClockwiseIcon />
        </Button>
        <MenuButton
          label={t('themeEditor.more')}
          icon={<DotsThreeIcon weight="bold" />}
          onAction={(key) => {
            if (key === 'import') runCommand('theme.import', {});
            if (key === 'export') runCommand('theme.export', {});
            if (key === 'delete') runCommand('theme.delete', {});
            if (key === 'revert') revert();
          }}
        >
          <MenuItem id="revert" isDisabled={!dirty}>
            {t('themeEditor.revert')}
          </MenuItem>
          <MenuItem id="import">{t('cmd.theme.import')}</MenuItem>
          <MenuItem id="export">{t('cmd.theme.export')}</MenuItem>
          <MenuItem id="delete" isDisabled={s.id === null}>
            {t('cmd.theme.delete')}
          </MenuItem>
        </MenuButton>
        <Button variant="icon" aria-label={t('themeEditor.close')} onPress={closeEditor}>
          <XIcon />
        </Button>
      </header>
      <p className={styles.based}>
        {s.id === null
          ? t('themeEditor.basedOn', { name: themeName(s.from, all.get(s.from)) })
          : t('themeEditor.editing', { name: s.original?.name ?? '' })}
      </p>

      <div className={styles.top}>
        <NameField name={draft.name} />
        {schemes.length > 1 && (
          <Choice
            label={t('themeEditor.variant')}
            value={scheme}
            options={schemes.map((x) => ({ value: x, label: t(`themeEditor.${x}`) }))}
            onChange={setScheme}
          />
        )}
      </div>

      <Contrast failures={failures} />

      <div className={styles.tools}>
        <Button
          variant="quiet"
          onPress={() => {
            setInspected(null);
            setInspecting((v) => !v);
          }}
          data-state={inspecting ? 'on' : 'off'}
          aria-pressed={inspecting}
        >
          <CursorClickIcon />
          {t('themeEditor.inspect')}
        </Button>
        <Button
          variant="quiet"
          onPress={() => {
            generate('seeds');
          }}
        >
          {t('themeEditor.generate')}
        </Button>
        <Button
          variant="quiet"
          onPress={() => {
            generate('harmonize');
          }}
        >
          {t('themeEditor.harmonize')}
        </Button>
        <Button
          variant="quiet"
          onPress={() => {
            generate('random');
          }}
        >
          {t('themeEditor.randomize')}
        </Button>
      </div>
      {inspecting && <p className={styles.hint}>{t('themeEditor.inspectHint')}</p>}
      {inspected && (
        <section className={styles.inspected} data-ui="theme-inspected" aria-live="polite">
          <p className={styles.hint}>
            {t(
              inspected.tokens.length > 0 ? 'themeEditor.inspected' : 'themeEditor.inspectedNone',
              {
                name: inspected.ui,
              },
            )}
          </p>
          <div className={styles.chips}>
            {inspected.tokens.map((name) => (
              <Button
                key={name}
                variant="quiet"
                onPress={() => {
                  setSelected(name);
                  document
                    .querySelector(`[data-ui="theme-token"][data-token="${name}"] input`)
                    ?.scrollIntoView({ block: 'center' });
                }}
              >
                <span className={styles.chipSwatch} style={swatch(name)} aria-hidden />
                {name}
              </Button>
            ))}
          </div>
        </section>
      )}

      {GROUPS.map(([group]) => (
        <section key={group} className={styles.group} aria-labelledby={`theme-group-${group}`}>
          <h3 id={`theme-group-${group}`} className={styles.heading}>
            {t(`themeEditor.group.${group}`)}
          </h3>
          {TOKENS.filter((n) => groupOf(n) === group).map((name) => (
            <TokenRow
              key={name}
              name={name}
              value={tokens[name] ?? ''}
              tokens={tokens}
              own={own(name)}
              warning={failing.has(name)}
              open={selected === name}
              onToggle={() => {
                setSelected(selected === name ? null : name);
              }}
            />
          ))}
        </section>
      ))}

      <footer className={styles.footer}>
        <span className={styles.state}>
          {dirty ? t('themeEditor.unsaved') : t('themeEditor.saved')}
        </span>
        <Button
          variant="primary"
          isDisabled={!dirty && s.id !== null}
          onPress={() => {
            void save().then((saved) => {
              if (!saved) showNotice({ level: 'error', messageKey: 'themeEditor.error.save' });
            });
          }}
        >
          {s.id === null ? t('themeEditor.saveNew') : t('themeEditor.save')}
        </Button>
      </footer>
    </aside>
  );
}

/** The theme's name; one that is empty or too long is shown but not kept. */
function NameField({ name }: { name: string }): React.JSX.Element {
  const [text, setText] = useState(name);
  const [bad, setBad] = useState(false);
  // Undo, redo or a save changed it: show the draft's name again.
  const [shown, setShown] = useState(name);
  if (shown !== name) {
    setShown(name);
    setText(name);
    setBad(false);
  }
  return (
    <>
      <TextField
        label={t('themeEditor.name')}
        value={text}
        onChange={(v) => {
          setText(v);
          setBad(!setName(v));
        }}
        isInvalid={bad}
        {...(bad && { 'aria-describedby': 'theme-name-error' })}
      />
      {bad && (
        <p id="theme-name-error" className={styles.error}>
          {t('themeEditor.error.name')}
        </p>
      )}
    </>
  );
}

/** The token's live value as a swatch: the page draws `var(--token)`, never theme text. */
const swatch = (name: ThemeToken): React.CSSProperties => ({ background: `var(${name})` });

function Contrast({ failures }: { failures: readonly ContrastFailure[] }): React.JSX.Element {
  // A pair with a color the check can't work out has no ratio (min is Infinity).
  const label = (f: ContrastFailure): string =>
    f.min === Infinity
      ? t('themeEditor.contrast.unknown', { fg: f.fg, bg: f.bg })
      : t(f.over ? 'themeEditor.contrast.pairOver' : 'themeEditor.contrast.pair', {
          fg: f.fg,
          bg: f.bg,
          over: f.over ?? '',
          ratio: f.ratio.toFixed(2),
          min: String(f.min),
        });
  return (
    <section
      className={styles.contrast}
      data-ui="theme-contrast"
      data-state={failures.length > 0 ? 'fail' : 'pass'}
      aria-live="polite"
    >
      {failures.length === 0 ? (
        <p className={styles.pass}>{t('themeEditor.contrast.ok')}</p>
      ) : (
        <>
          <p className={styles.fail}>
            <WarningIcon aria-hidden />
            {t('themeEditor.contrast.fail', { count: failures.length })}
          </p>
          <ul className={styles.failures}>
            {failures.slice(0, LISTED).map((f) => (
              <li key={`${f.fg}/${f.bg}/${f.over ?? ''}`}>{label(f)}</li>
            ))}
            {failures.length > LISTED && (
              <li>{t('themeEditor.contrast.more', { count: failures.length - LISTED })}</li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

function TokenRow({
  name,
  value,
  tokens,
  own,
  warning,
  open,
  onToggle,
}: {
  name: ThemeToken;
  value: string;
  tokens: Readonly<Record<string, string>>;
  own: boolean;
  warning: boolean;
  open: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  const [text, setText] = useState(value);
  const [problem, setProblem] = useState<EditProblem>(null);
  // A slider, undo or the generator changed it: show the draft's value again.
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value);
    setProblem(null);
  }
  const color = THEME_TOKENS[name] === 'color';
  const errorId = `theme-token-error-${name}`;
  return (
    <div
      className={styles.row}
      data-ui="theme-token"
      data-token={name}
      data-state={warning ? 'warning' : own ? 'changed' : 'idle'}
    >
      <div className={styles.line}>
        {color && (
          <Button
            variant="icon"
            aria-label={t('themeEditor.adjust', { token: name })}
            aria-expanded={open}
            onPress={onToggle}
          >
            <span className={styles.swatch} style={swatch(name)} />
          </Button>
        )}
        <TextField
          label={name}
          value={text}
          onChange={(v) => {
            setText(v);
            // An empty field changes nothing; the reset button removes a value.
            setProblem(v.trim() === '' ? null : setToken(name, v));
          }}
          isInvalid={problem !== null}
          {...(problem && { 'aria-describedby': errorId })}
        />
        {warning && (
          <span className={styles.warning} title={t('themeEditor.hardToRead')}>
            <WarningIcon aria-label={t('themeEditor.hardToRead')} />
          </span>
        )}
        {own && (
          <Button
            variant="icon"
            aria-label={t('themeEditor.reset', { token: name })}
            onPress={() => {
              setToken(name, null);
            }}
          >
            <ArrowCounterClockwiseIcon />
          </Button>
        )}
      </div>
      {problem && (
        <p id={errorId} className={styles.error}>
          {t(problem)}
        </p>
      )}
      {color && open && <ColorSliders name={name} tokens={tokens} />}
    </div>
  );
}

/** Lightness, chroma, hue and opacity of a color token, whatever its value resolves to. */
function ColorSliders({
  name,
  tokens,
}: {
  name: ThemeToken;
  tokens: Readonly<Record<string, string>>;
}): React.JSX.Element | null {
  const c = parseColor(tokens[name] ?? '', (n) => tokens[n]);
  if (!c) return null;
  const axes = [
    ['l', 0, 1, 0.005],
    ['c', 0, 0.37, 0.001],
    ['h', 0, 360, 1],
    ['alpha', 0, 1, 0.01],
  ] as const;
  return (
    <div className={styles.sliders}>
      {axes.map(([axis, min, max, step]) => (
        <label key={axis} className={styles.slider}>
          <span className={styles.axis}>{t(`themeEditor.axis.${axis}`)}</span>
          <Slider
            aria-label={t('themeEditor.axisOf', {
              token: name,
              axis: t(`themeEditor.axis.${axis}`),
            })}
            minValue={min}
            maxValue={max}
            step={step}
            value={c[axis]}
            onChange={(v) => {
              setToken(name, formatOklch({ ...c, [axis]: v }));
            }}
          />
          <span className={styles.number}>{Number(c[axis].toFixed(3))}</span>
        </label>
      ))}
    </div>
  );
}

/**
 * While on, the next click outside the editor (or Enter on the focused element) picks an element
 * instead of acting on it, and a box follows the pointer. Escape stops.
 */
function useInspector(
  on: boolean,
  panel: React.RefObject<HTMLElement | null>,
  pick: (el: Element) => void,
  stop: () => void,
): void {
  const onPick = useEffectEvent(pick);
  const onStop = useEffectEvent(stop);
  useEffect(() => {
    if (!on) return;
    const box = document.createElement('div');
    box.className = styles.inspectBox ?? '';
    box.dataset.ui = 'theme-inspect-box';
    box.hidden = true;
    document.body.append(box);
    const outside = (e: Event): e is Event & { target: Element } =>
      e.target instanceof Element && !panel.current?.contains(e.target);
    const hover = (e: Event): void => {
      box.hidden = !outside(e);
      if (!outside(e)) return;
      const r = e.target.getBoundingClientRect();
      Object.assign(box.style, {
        top: `${String(r.top)}px`,
        left: `${String(r.left)}px`,
        width: `${String(r.width)}px`,
        height: `${String(r.height)}px`,
      });
    };
    // Presses outside the editor are swallowed, so picking never plays, opens or drags anything.
    const block = (e: Event): void => {
      if (!outside(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === 'click') onPick(e.target);
    };
    // From the keyboard: Enter or Space on the focused element picks it.
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' && !(['Enter', ' '].includes(e.key) && outside(e))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') onStop();
      else if (e.target instanceof Element) onPick(e.target);
    };
    const presses = [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'contextmenu',
    ];
    window.addEventListener('pointerover', hover, true);
    for (const type of presses) window.addEventListener(type, block, true);
    window.addEventListener('keydown', key, true);
    return () => {
      box.remove();
      window.removeEventListener('pointerover', hover, true);
      for (const type of presses) window.removeEventListener(type, block, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [on, panel]);
}
