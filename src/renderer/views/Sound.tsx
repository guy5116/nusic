// Sound (phase-4 §4.3): the output device, its volume limit and EQ, balance and mono. Every
// change is a command or a setting; main applies it to the device in use (ADR-243).
import { TrashIcon, UploadSimpleIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Group, Input, Label, NumberField } from 'react-aria-components';
import {
  AUTOEQ_MAX_BYTES,
  BAND_DB,
  FILTER_TYPES,
  FILTERS_MAX,
  GRAPHIC_FREQS,
  PRESET_NAME_MAX,
  graphic,
  parseParametricEq,
  preampOf,
  type EqPreset,
  type Filter,
} from '../../shared/eq';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { showNotice } from '../stores/notices';
import { useOutput } from '../stores/output';
import { setSetting, useSetting } from '../stores/settings';
import { Button, Choice, Select, Slider, Switch } from '../ui/controls';
import styles from './Sound.module.css';

const SYSTEM = 'system';
const OFF = 'off';
const FLAT = GRAPHIC_FREQS.map(() => 0);

const presetLabel = (p: EqPreset): string => (p.builtin ? t(`eq.preset.${p.name}`) : p.name);
const bandLabel = (f: number): string => (f >= 1000 ? t('eq.khz', { n: f / 1000 }) : String(f));
const db = (v: number): string => t('eq.db', { value: (v > 0 ? '+' : '') + v.toFixed(1) });

export function Sound(): React.JSX.Element {
  const view = useOutput((s) => s.view);
  const cap = useSetting('device.volumeCap');
  const balance = useSetting('output.balance');
  const mono = useSetting('output.mono');
  if (!view) return <div className={styles.view} data-ui="sound-view" />;
  const { devices, selected, current, presets } = view;
  const preset = presets.find((p) => p.id === view.presetId) ?? null;
  // The chosen device while it isn't connected: still shown as the choice.
  const away = selected && !devices.some((d) => d.id === selected.id) ? selected : null;
  // Its id is gone and more than one device has its label: the user has to say which (§4.3).
  const twins = away !== null && devices.filter((d) => d.label === away.label).length > 1;
  const status = twins
    ? t('sound.twins', { label: away.label })
    : current.missing
      ? t('sound.missing', { label: selected?.label ?? '' })
      : current.coarse
        ? t('sound.coarse')
        : t('sound.profileFor', { label: current.label });

  return (
    <div className={styles.view} data-ui="sound-view">
      <h1 className={styles.heading}>{t('sound.title')}</h1>

      <section className={styles.section} aria-labelledby="sound-output">
        <h2 id="sound-output" className={styles.sectionTitle}>
          {t('sound.output')}
        </h2>
        <div
          className={styles.row}
          data-ui="sound-device"
          data-state={current.missing ? 'missing' : 'ok'}
        >
          <Select
            label={t('sound.device')}
            ui="output-device"
            value={selected?.id ?? SYSTEM}
            options={[
              { value: SYSTEM, label: t('sound.systemDefault') },
              ...devices.map((d) => ({ value: d.id, label: d.label })),
              ...(away ? [{ value: away.id, label: away.label }] : []),
            ]}
            onChange={(v) => {
              runCommand('output.select', { deviceId: v === SYSTEM ? null : v });
            }}
          />
          <p className={styles.desc}>{status}</p>
          <div className={styles.inline}>
            <span className={styles.label}>{t('sound.volumeCap')}</span>
            <Slider
              aria-label={t('sound.volumeCap')}
              minValue={0}
              maxValue={1}
              step={0.01}
              value={cap}
              onChange={(v) => {
                setSetting('device.volumeCap', v);
              }}
            />
            <span className={styles.value}>{t('sound.percent', { n: Math.round(cap * 100) })}</span>
          </div>
        </div>
      </section>

      <Equalizer presets={presets} preset={preset} />

      <section className={styles.section} aria-labelledby="sound-balance">
        <h2 id="sound-balance" className={styles.sectionTitle}>
          {t('sound.balance')}
        </h2>
        <div className={styles.row}>
          <div className={styles.inline}>
            <span className={styles.label}>{t('sound.left')}</span>
            <Slider
              aria-label={t('sound.balance')}
              minValue={-1}
              maxValue={1}
              step={0.05}
              origin={0}
              value={balance}
              onChange={(v) => {
                setSetting('output.balance', v);
              }}
            />
            <span className={styles.label}>{t('sound.right')}</span>
          </div>
          <Switch
            isSelected={mono}
            onChange={(on) => {
              setSetting('output.mono', on);
            }}
          >
            {t('set.mono.label')}
          </Switch>
        </div>
      </section>
    </div>
  );
}

function Equalizer({
  presets,
  preset,
}: {
  presets: EqPreset[];
  preset: EqPreset | null;
}): React.JSX.Element {
  const kind = preset?.kind ?? 'graphic';
  const filters = preset?.filters ?? graphic(FLAT);
  const file = useRef<HTMLInputElement>(null);
  // `eq.chooseFile` (the palette) opens the picker; the first render is not a request.
  const pick = useOutput((s) => s.pick);
  const seen = useRef(pick);
  useEffect(() => {
    if (pick !== seen.current) file.current?.click();
    seen.current = pick;
  }, [pick]);

  const load = async (f: File): Promise<void> => {
    if (f.size > AUTOEQ_MAX_BYTES) {
      showNotice({ level: 'error', messageKey: 'error.eq.tooLarge' });
      return;
    }
    // Parsed here, in the sandboxed renderer; main checks the result (ADR-242).
    const r = parseParametricEq(await f.text());
    if (!r.ok) {
      showNotice({
        level: 'error',
        messageKey: r.error.messageKey,
        params: { line: Number(r.error.detail ?? 0) },
      });
      return;
    }
    const name =
      f.name
        .replace(/\.txt$/i, '')
        .replace(/\s*ParametricEQ$/i, '')
        .trim()
        .slice(0, PRESET_NAME_MAX) || t('eq.imported');
    runCommand('eq.import', { name, ...r.value });
  };

  return (
    <section className={styles.section} aria-labelledby="sound-eq">
      <h2 id="sound-eq" className={styles.sectionTitle}>
        {t('sound.eq')}
      </h2>
      <div className={styles.row} data-ui="eq" data-state={preset ? kind : 'off'}>
        <div className={styles.toolbar}>
          <div className={styles.preset}>
            <Select
              label={t('sound.preset')}
              ui="eq-preset"
              value={preset ? String(preset.id) : OFF}
              options={[
                { value: OFF, label: t('sound.off') },
                ...presets.map((p) => ({ value: String(p.id), label: presetLabel(p) })),
              ]}
              onChange={(v) => {
                runCommand('eq.select', { presetId: v === OFF ? null : Number(v) });
              }}
            />
          </div>
          <Choice
            label={t('sound.mode')}
            ui="eq-mode"
            value={kind}
            options={[
              { value: 'graphic', label: t('sound.graphic') },
              { value: 'parametric', label: t('sound.parametric') },
            ]}
            onChange={(k) => {
              if (k === kind) return;
              runCommand('eq.edit', {
                kind: k,
                // A graphic EQ carries over as ten filters; the other way starts flat.
                filters: k === 'parametric' ? filters : graphic(FLAT),
              });
            }}
          />
        </div>
        {kind === 'graphic' ? (
          // Not keyed on the preset: the first step of a drag on a built-in makes a new one.
          <Bands filters={filters} />
        ) : (
          <Filters key={preset?.id ?? OFF} filters={filters} />
        )}
        <div className={styles.footer}>
          <p className={styles.desc}>
            {t('sound.preamp', { db: db(preset ? preampOf(preset) : 0) })}
          </p>
          <Button
            onPress={() => {
              file.current?.click();
            }}
          >
            <UploadSimpleIcon aria-hidden /> {t('cmd.eq.import')}
          </Button>
          {preset && !preset.builtin && (
            <Button
              onPress={() => {
                runCommand('eq.delete', { presetId: preset.id });
              }}
            >
              <TrashIcon aria-hidden /> {t('sound.deletePreset')}
            </Button>
          )}
          <input
            ref={file}
            type="file"
            accept=".txt,text/plain"
            hidden
            data-ui="eq-import-file"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) void load(f);
            }}
          />
        </div>
      </div>
    </section>
  );
}

/** The graphic EQ: ten sliders. A drag shows at once and is sent per 0.5 dB step. */
function Bands({ filters }: { filters: Filter[] }): React.JSX.Element {
  const saved = filters.map((f) => f.gain);
  const [draft, setDraft] = useState<number[] | null>(null);
  const gains = draft ?? saved;
  return (
    <div className={styles.bands} data-ui="eq-bands">
      {GRAPHIC_FREQS.map((f, i) => (
        <div key={f} className={styles.band} data-ui="eq-band">
          <span className={styles.value}>{db(gains[i] ?? 0)}</span>
          <div className={styles.bandSlider}>
            <Slider
              aria-label={t('eq.band', { freq: f })}
              orientation="vertical"
              minValue={-BAND_DB}
              maxValue={BAND_DB}
              step={0.5}
              origin={0}
              value={gains[i] ?? 0}
              onChange={(v) => {
                const next = gains.map((g, j) => (j === i ? v : g));
                setDraft(next);
                runCommand('eq.edit', { kind: 'graphic', filters: graphic(next) });
              }}
              onChangeEnd={() => {
                setDraft(null);
              }}
            />
          </div>
          <span className={styles.label}>{bandLabel(f)}</span>
        </div>
      ))}
    </div>
  );
}

const LIMITS = {
  freq: { min: 10, max: 22_000, step: 1 },
  gain: { min: -30, max: 30, step: 0.1 },
  q: { min: 0.1, max: 30, step: 0.01 },
} as const;

/** The parametric EQ: a row per filter. A field is sent when it is committed. */
function Filters({ filters }: { filters: Filter[] }): React.JSX.Element {
  const save = (next: Filter[]): void => {
    runCommand('eq.edit', { kind: 'parametric', filters: next });
  };
  const change = (i: number, patch: Partial<Filter>): void => {
    save(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  };
  return (
    <div className={styles.filters}>
      {filters.map((f, i) => (
        <div key={i} className={styles.filter} data-ui="eq-filter">
          <Select
            label={t('sound.filterType')}
            value={f.type}
            options={FILTER_TYPES.map((type) => ({ value: type, label: t(`eq.type.${type}`) }))}
            onChange={(type) => {
              change(i, { type });
            }}
          />
          {(['freq', 'gain', 'q'] as const).map((field) => (
            <NumberField
              key={field}
              className={styles.number ?? ''}
              value={f[field]}
              minValue={LIMITS[field].min}
              maxValue={LIMITS[field].max}
              step={LIMITS[field].step}
              // Web Audio's shelves have a fixed slope (ADR-242).
              isDisabled={field === 'q' && f.type !== 'peaking'}
              onChange={(v) => {
                if (Number.isFinite(v)) change(i, { [field]: v });
              }}
            >
              <Label className={styles.label ?? ''}>{t(`sound.${field}`)}</Label>
              <Group className={styles.group ?? ''}>
                <AriaButton slot="decrement" className={styles.step ?? ''}>
                  −
                </AriaButton>
                <Input className={styles.input ?? ''} />
                <AriaButton slot="increment" className={styles.step ?? ''}>
                  +
                </AriaButton>
              </Group>
            </NumberField>
          ))}
          <Button
            variant="icon"
            aria-label={t('sound.removeFilter')}
            onPress={() => {
              save(filters.filter((_, j) => j !== i));
            }}
          >
            <TrashIcon aria-hidden />
          </Button>
        </div>
      ))}
      <div>
        <Button
          isDisabled={filters.length >= FILTERS_MAX}
          onPress={() => {
            save([...filters, { type: 'peaking', freq: 1000, gain: 0, q: 1 }]);
          }}
        >
          {t('sound.addFilter')}
        </Button>
      </div>
    </div>
  );
}
