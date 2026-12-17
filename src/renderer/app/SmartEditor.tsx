// The smart playlist rule editor (phase-4 §4.5, ADR-265): a name, rules of field, condition and
// value in groups that match all or any (nested up to SMART_DEPTH_MAX), a sort and an optional
// limit, and a live count of the songs they match. The dialog is UI state; saving is the
// `playlist.saveSmart` command, and main compiles the rules (ADR-261).
import { PlusIcon, XIcon } from '@phosphor-icons/react';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { t } from '../../shared/i18n';
import { PLAYLIST_NAME_MAX, PlaylistNameSchema } from '../../shared/library';
import {
  DATE_OPS,
  DATE_UNITS,
  fieldKind,
  isGroup,
  NEW_SMART,
  NUMBER_OPS,
  ruleFor,
  SMART_DEPTH_MAX,
  SMART_FIELDS,
  SMART_LIMIT_MAX,
  SMART_SORTS,
  SMART_TEXT_MAX,
  SmartRulesSchema,
  TEXT_OPS,
  type SmartGroup,
  type SmartRule,
  type SmartRules,
} from '../../shared/smart';
import { runCommand } from '../commands';
import { useUi } from '../stores/ui';
import { Button, Checkbox, Dialog, Select, TextField } from '../ui/controls';
import styles from './SmartEditor.module.css';

export function SmartEditor(): React.JSX.Element {
  const req = useUi((s) => s.smartDialog);
  const close = useUi((s) => s.closeSmart);
  return (
    <Dialog
      isOpen={req !== null}
      onClose={close}
      title={t(req?.id == null ? 'smart.title.new' : 'smart.title.edit')}
      ui="smart-editor"
      wide
    >
      {req && <Load key={req.id ?? 'new'} id={req.id} close={close} />}
    </Dialog>
  );
}

/** A new playlist starts from NEW_SMART; an existing one from its saved name and rules. */
function Load({ id, close }: { id: number | null; close: () => void }): React.JSX.Element | null {
  const [saved, setSaved] = useState<{ name: string; rules: SmartRules } | null>(null);
  useEffect(() => {
    if (id === null) return;
    let live = true;
    void window.nusic.playlists.get({ id }).then((r) => {
      const p = r.ok ? r.value.playlist : null;
      if (!live) return;
      if (p?.rules) setSaved({ name: p.name, rules: p.rules });
      else close();
    });
    return () => {
      live = false;
    };
  }, [id, close]);
  if (id === null) return <Editor id={null} name="" rules={NEW_SMART} close={close} />;
  return saved && <Editor id={id} name={saved.name} rules={saved.rules} close={close} />;
}

function Editor(props: {
  id: number | null;
  name: string;
  rules: SmartRules;
  close: () => void;
}): React.JSX.Element {
  const { id, close } = props;
  const [name, setName] = useState(props.name);
  const [rules, setRules] = useState(props.rules);
  const [count, setCount] = useState<number | null>(null);
  const parsed = SmartRulesSchema.safeParse(rules);
  const named = PlaylistNameSchema.safeParse(name);
  const json = JSON.stringify(rules);
  // The live count, once the rules are valid and have settled for a moment.
  useEffect(() => {
    const r = SmartRulesSchema.safeParse(JSON.parse(json));
    if (!r.success) return;
    let live = true;
    const timer = setTimeout(() => {
      void window.nusic.playlists.preview({ rules: r.data }).then((res) => {
        if (live && res.ok) setCount(res.value.count);
      });
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [json]);
  const submit = (e: SyntheticEvent): void => {
    e.preventDefault();
    if (!parsed.success || !named.success) return;
    runCommand('playlist.saveSmart', {
      ...(id === null ? {} : { id }),
      name: named.data,
      rules: parsed.data,
    });
    close();
  };
  const sortOptions = SMART_SORTS.map((s) => ({ value: s, label: t(`smart.sorts.${s}`) }));
  return (
    <form className={styles.editor} onSubmit={submit}>
      <TextField
        label={t('smart.name')}
        value={name}
        onChange={setName}
        maxLength={PLAYLIST_NAME_MAX}
        autoFocus
        isRequired
      />
      <GroupEditor
        group={rules}
        depth={1}
        onChange={(g) => {
          setRules({ ...rules, ...g });
        }}
      />
      <div className={styles.options} data-ui="smart-options">
        <div className={styles.limit}>
          <Checkbox
            isSelected={rules.limit !== null}
            onChange={(on) => {
              setRules({ ...rules, limit: on ? 25 : null });
            }}
          >
            {t('smart.limit')}
          </Checkbox>
          {rules.limit !== null && (
            <NumberField
              label={t('smart.limitCount')}
              value={rules.limit}
              min={1}
              max={SMART_LIMIT_MAX}
              onChange={(limit) => {
                setRules({ ...rules, limit });
              }}
            />
          )}
        </div>
        <Select
          label={t('smart.sortBy')}
          value={rules.sort.by}
          options={sortOptions}
          onChange={(by) => {
            setRules({ ...rules, sort: { ...rules.sort, by } });
          }}
        />
        <Select
          label={t('smart.order')}
          value={rules.sort.desc ? 'desc' : 'asc'}
          options={[
            { value: 'asc', label: t('smart.asc') },
            { value: 'desc', label: t('smart.desc') },
          ]}
          onChange={(o) => {
            setRules({ ...rules, sort: { ...rules.sort, desc: o === 'desc' } });
          }}
        />
      </div>
      <p className={styles.count} aria-live="polite" data-ui="smart-count">
        {!parsed.success ? t('smart.invalid') : count === null ? '' : t('smart.count', { count })}
      </p>
      <div className={styles.buttons}>
        <Button onPress={close}>{t('smart.cancel')}</Button>
        <Button type="submit" variant="primary" isDisabled={!parsed.success || !named.success}>
          {t(id === null ? 'smart.create' : 'smart.save')}
        </Button>
      </div>
    </form>
  );
}

/** A group's match, its rules and subgroups, and buttons to add more. */
function GroupEditor({
  group,
  depth,
  onChange,
  onRemove,
}: {
  group: SmartGroup;
  depth: number;
  onChange: (g: SmartGroup) => void;
  onRemove?: () => void;
}): React.JSX.Element {
  const put = (rules: SmartGroup['rules']): void => {
    onChange({ match: group.match, rules });
  };
  const replace = (i: number, r: SmartRule | SmartGroup): void => {
    put(group.rules.map((x, j) => (j === i ? r : x)));
  };
  const remove = (i: number): void => {
    put(group.rules.filter((_, j) => j !== i));
  };
  return (
    <div
      className={depth === 1 ? styles.root : styles.group}
      data-ui="smart-group"
      role="group"
      aria-label={t('smart.match')}
    >
      <div className={styles.groupHead}>
        <Select
          label={t('smart.match')}
          value={group.match}
          options={[
            { value: 'all', label: t('smart.matchAll') },
            { value: 'any', label: t('smart.matchAny') },
          ]}
          onChange={(match) => {
            onChange({ ...group, match });
          }}
        />
        {onRemove && (
          <Button variant="icon" aria-label={t('smart.remove')} onPress={onRemove}>
            <XIcon />
          </Button>
        )}
      </div>
      {group.rules.length === 0 && <p className={styles.hint}>{t('smart.noRules')}</p>}
      {group.rules.map((r, i) =>
        isGroup(r) ? (
          <GroupEditor
            key={i}
            group={r}
            depth={depth + 1}
            onChange={(g) => {
              replace(i, g);
            }}
            onRemove={() => {
              remove(i);
            }}
          />
        ) : (
          <RuleEditor
            key={i}
            rule={r}
            onChange={(x) => {
              replace(i, x);
            }}
            onRemove={() => {
              remove(i);
            }}
          />
        ),
      )}
      <div className={styles.add}>
        <Button
          onPress={() => {
            put([...group.rules, ruleFor('artist')]);
          }}
        >
          <PlusIcon aria-hidden /> {t('smart.addRule')}
        </Button>
        {depth < SMART_DEPTH_MAX && (
          <Button
            onPress={() => {
              put([...group.rules, { match: 'any', rules: [ruleFor('artist')] }]);
            }}
          >
            <PlusIcon aria-hidden /> {t('smart.addGroup')}
          </Button>
        )}
      </div>
    </div>
  );
}

const OPS = { text: TEXT_OPS, number: NUMBER_OPS, loved: ['is'], date: DATE_OPS } as const;

/** One rule: field, condition, value. Labels are for screen readers; the row reads as a sentence. */
function RuleEditor({
  rule,
  onChange,
  onRemove,
}: {
  rule: SmartRule;
  onChange: (r: SmartRule) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const kind = fieldKind(rule.field);
  const set = (patch: Partial<SmartRule>): void => {
    onChange({ ...rule, ...patch } as SmartRule);
  };
  return (
    <div className={styles.rule} data-ui="smart-rule">
      <Select
        labelHidden
        label={t('smart.field')}
        value={rule.field}
        options={SMART_FIELDS.map((f) => ({ value: f, label: t(`smart.fields.${f}`) }))}
        onChange={(f) => {
          onChange(ruleFor(f, rule));
        }}
      />
      <Select
        labelHidden
        label={t('smart.op')}
        value={rule.op}
        options={OPS[kind].map((o) => ({ value: o, label: t(`smart.ops.${o}`) }))}
        onChange={(op) => {
          set({ op });
        }}
      />
      <div className={styles.value}>
        {rule.field === 'loved' ? (
          <Select
            labelHidden
            label={t('smart.value')}
            value={rule.value ? 'yes' : 'no'}
            options={[
              { value: 'yes', label: t('smart.yes') },
              { value: 'no', label: t('smart.no') },
            ]}
            onChange={(v) => {
              set({ value: v === 'yes' });
            }}
          />
        ) : typeof rule.value === 'string' ? (
          <TextField
            labelHidden
            label={t('smart.value')}
            value={rule.value}
            maxLength={SMART_TEXT_MAX}
            onChange={(value) => {
              set({ value });
            }}
          />
        ) : typeof rule.value === 'number' ? (
          <NumberField
            labelHidden
            label={t('smart.value')}
            value={rule.value}
            min={0}
            max={rule.field === 'rating' ? 5 : 1_000_000_000}
            onChange={(value) => {
              set({ value });
            }}
          />
        ) : (
          <DateValue
            value={rule.value}
            onChange={(value) => {
              set({ value });
            }}
          />
        )}
      </div>
      <Button variant="icon" aria-label={t('smart.remove')} onPress={onRemove}>
        <XIcon />
      </Button>
    </div>
  );
}

interface Span {
  amount: number;
  unit: (typeof DATE_UNITS)[number];
}

function DateValue({
  value,
  onChange,
}: {
  value: Span;
  onChange: (v: Span) => void;
}): React.JSX.Element {
  return (
    <div className={styles.span}>
      <NumberField
        labelHidden
        label={t('smart.value')}
        value={value.amount}
        min={1}
        max={10_000}
        onChange={(amount) => {
          onChange({ ...value, amount });
        }}
      />
      <Select
        labelHidden
        label={t('smart.unit')}
        value={value.unit}
        options={DATE_UNITS.map((u) => ({ value: u, label: t(`smart.units.${u}`) }))}
        onChange={(unit) => {
          onChange({ ...value, unit });
        }}
      />
    </div>
  );
}

/**
 * A whole number typed as text. What doesn't parse, or is out of range, reaches the rules as
 * NaN, which keeps Save disabled until it is fixed; the field shows what was typed.
 */
function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  labelHidden = false,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  labelHidden?: boolean;
}): React.JSX.Element {
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  // Another rule took this row's place (a removal above it): show its value.
  if (!Object.is(seen, value)) {
    setSeen(value);
    setText(Number.isNaN(value) ? text : String(value));
  }
  const parse = (s: string): number => {
    const n = /^\s*\d+\s*$/.test(s) ? Number(s) : NaN;
    return n >= min && n <= max ? n : NaN;
  };
  return (
    <TextField
      label={label}
      labelHidden={labelHidden}
      value={text}
      inputMode="numeric"
      isInvalid={Number.isNaN(parse(text))}
      onChange={(s) => {
        const n = parse(s);
        setText(s);
        setSeen(n);
        onChange(n);
      }}
    />
  );
}
