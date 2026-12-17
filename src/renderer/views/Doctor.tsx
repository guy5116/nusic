// The Library Doctor (phase-4 §4.8): the checks on the left with their counts, the open check's
// findings on the right. Every fix opens a preview of exactly what it changes, and Undo reverts
// it. The findings list is virtualized: a library can have thousands of untagged songs.
import { WarningIcon } from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef, useState } from 'react';
import { RadioButton, RadioField, RadioGroup } from 'react-aria-components';
import { SCHEME_MEDIA } from '../../shared/constants';
import {
  DOCTOR_CHECKS,
  FIX_MAX,
  type CheckId,
  type DoctorSong,
  type Finding,
} from '../../shared/doctor';
import { t } from '../../shared/i18n';
import { formatTime } from '../app/NowPlayingBar';
import { runCommand } from '../commands';
import {
  albumArtist,
  chosen,
  closePreview,
  fix,
  ignore,
  keeper,
  open,
  openPreview,
  plan,
  show,
  size,
  toggle,
  toggleAll,
  useDoctor,
  type Plan,
} from '../stores/doctor';
import { useUi } from '../stores/ui';
import { Button, Checkbox, Dialog, ProgressBar, Select } from '../ui/controls';
import styles from './Doctor.module.css';

/** The preview names this many changes, the rest counted: a plain list stays under 200 rows. */
const PREVIEW_LINES = 150;
const length = (ms: number | null): string => (ms === null ? '' : formatTime(ms / 1000));
const kbps = (b: number | null): string =>
  b === null ? '' : t('doctor.kbps', { kbps: Math.round(b / 1000) });
const fmt = (s: DoctorSong): string => [s.codec, kbps(s.bitrate)].filter(Boolean).join(' · ');

export function Doctor(): React.JSX.Element {
  const summary = useDoctor((s) => s.summary);
  const check = useDoctor((s) => s.check);
  useEffect(open, []);
  return (
    <div className={styles.page} data-ui="doctor-view">
      <header className={styles.head}>
        <h1 className={styles.title}>{t('doctor.title')}</h1>
        <p className={styles.body}>{t('doctor.body')}</p>
      </header>
      <Status />
      <div className={styles.panes}>
        <nav className={styles.checks} aria-label={t('doctor.checks')} data-ui="doctor-checks">
          {DOCTOR_CHECKS.map((id) => {
            const count = summary?.counts.find((c) => c.id === id)?.count ?? 0;
            return (
              <button
                key={id}
                type="button"
                className={styles.check}
                data-ui="doctor-check"
                data-check={id}
                data-state={id === check ? 'current' : count > 0 ? 'found' : 'clear'}
                aria-current={id === check ? 'page' : undefined}
                onClick={() => {
                  show(id);
                }}
              >
                <span className={styles.checkName}>{t(`doctor.check.${id}.title`)}</span>
                <span className={styles.badge}>{count}</span>
              </button>
            );
          })}
        </nav>
        <Findings />
      </div>
      <Preview />
    </div>
  );
}

/** What the Doctor is reading, and the measures older songs lack. */
function Status(): React.JSX.Element | null {
  const s = useDoctor((x) => x.summary);
  if (!s) return null;
  const { running, done, total } = s.probe;
  return (
    <section className={styles.status} data-ui="doctor-status" aria-live="polite">
      {running && total > 0 ? (
        <div className={styles.progress}>
          <span>{t('doctor.reading', { done, total })}</span>
          <ProgressBar label={t('doctor.readingLabel')} value={done} max={total} />
        </div>
      ) : (
        <span className={styles.statusText}>{t('doctor.upToDate')}</span>
      )}
      {s.analyzing > 0 && (
        <span className={styles.statusText}>{t('doctor.analyzing', { count: s.analyzing })}</span>
      )}
      {s.unmeasured > 0 && (
        <Button
          data-ui="doctor-measure"
          onPress={() => {
            runCommand('doctor.measure', {});
          }}
        >
          {t('doctor.measure', { count: s.unmeasured })}
        </Button>
      )}
      {s.ignored > 0 && (
        <Button
          data-ui="doctor-unignore"
          onPress={() => {
            runCommand('doctor.unignore', {});
          }}
        >
          {t('doctor.unignore', { count: s.ignored })}
        </Button>
      )}
    </section>
  );
}

/** The open check: what it looks for, its fix and its findings. */
function Findings(): React.JSX.Element {
  const check = useDoctor((s) => s.check);
  const findings = useDoctor((s) => s.findings);
  const total = useDoctor((s) => s.total);
  const off = useDoctor((s) => s.off);
  const on =
    (findings?.length ?? 0) - [...off].filter((k) => findings?.some((f) => f.key === k)).length;
  const pane = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: findings?.length ?? 0,
    getScrollElement: () => pane.current,
    estimateSize: () => 64,
    overscan: 6,
  });
  return (
    <section
      className={styles.findings}
      data-ui="doctor-findings"
      data-check={check}
      aria-labelledby="doctor-check-title"
    >
      <div className={styles.findingsHead}>
        <h2 id="doctor-check-title" className={styles.checkTitle}>
          {t(`doctor.check.${check}.title`)}
        </h2>
        <p className={styles.body}>{t(`doctor.check.${check}.body`)}</p>
        {findings && findings.length > 0 && (
          <div className={styles.actions}>
            <Checkbox
              isSelected={on === findings.length}
              isIndeterminate={on > 0 && on < findings.length}
              onChange={toggleAll}
            >
              {t('doctor.chosen', { count: on, total })}
            </Checkbox>
            <span className={styles.grow} />
            <Button data-ui="doctor-ignore" isDisabled={on === 0} onPress={ignore}>
              {t('doctor.ignore')}
            </Button>
            <Button
              variant="primary"
              data-ui="doctor-fix"
              isDisabled={on === 0 || size(plan(check, chosen())) === 0}
              onPress={openPreview}
            >
              {t(`doctor.check.${check}.fix`)}
            </Button>
          </div>
        )}
      </div>
      {findings === null ? null : findings.length === 0 ? (
        <p className={styles.empty} data-ui="doctor-empty">
          {t('doctor.none')}
        </p>
      ) : (
        <div
          ref={pane}
          className={styles.list}
          role="list"
          aria-label={t(`doctor.check.${check}.title`)}
        >
          <div className={styles.sizer} style={{ height: v.getTotalSize() }}>
            {v.getVirtualItems().map((it) => {
              const f = findings[it.index];
              if (!f) return null;
              return (
                <div
                  key={f.key}
                  ref={v.measureElement}
                  data-index={it.index}
                  role="listitem"
                  className={styles.finding}
                  data-ui="doctor-finding"
                  data-state={off.has(f.key) ? 'off' : 'on'}
                  style={{ transform: `translateY(${String(it.start)}px)` }}
                >
                  <Checkbox
                    isSelected={!off.has(f.key)}
                    onChange={(x) => {
                      toggle(f.key, x);
                    }}
                    aria-label={t('doctor.choose', { name: f.songs[0]?.title ?? '' })}
                  >
                    {null}
                  </Checkbox>
                  <FindingBody check={check} f={f} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function Song({ s, extra }: { s: DoctorSong; extra?: string }): React.JSX.Element {
  return (
    <span className={styles.song}>
      <span className={styles.songTitle}>{s.title}</span>
      <span className={styles.songMeta}>
        {[s.artist, s.album, length(s.durationMs), extra].filter(Boolean).join(' · ')}
      </span>
      <span className={styles.where}>{s.where}</span>
    </span>
  );
}

/** One finding as its check describes it. */
function FindingBody({ check, f }: { check: CheckId; f: Finding }): React.JSX.Element {
  const keep = useDoctor((s) => s.keep[f.key]);
  const choice = useDoctor((s) => s.choice[f.key]);
  const [s] = f.songs;
  if (!s) return <span />;
  switch (check) {
    case 'duplicates':
    case 'similar':
      // The copy to keep; the others go to the trash. Their playlist items move to it.
      return (
        <RadioGroup
          aria-label={t('doctor.keep')}
          value={String(keep ?? keeper(f))}
          onChange={(v) => {
            useDoctor.setState((st) => ({ keep: { ...st.keep, [f.key]: Number(v) } }));
          }}
          className={styles.group ?? ''}
        >
          {f.songs.map((x) => {
            const kept = x.id === (keep ?? keeper(f));
            return (
              <RadioField key={x.id} value={String(x.id)}>
                <RadioButton
                  className={styles.copy ?? ''}
                  data-ui="doctor-copy"
                  data-state={kept ? 'keep' : 'trash'}
                >
                  <span className={styles.tag}>
                    {kept ? t('doctor.keepThis') : t('doctor.trashThis')}
                  </span>
                  <Song s={x} extra={[fmt(x), t('doctor.plays', { count: x.plays })].join(' · ')} />
                </RadioButton>
              </RadioField>
            );
          })}
        </RadioGroup>
      );
    case 'albumArtist':
      return (
        <div className={styles.group}>
          <span className={styles.song}>
            <span className={styles.songTitle}>{s.album}</span>
            <span className={styles.songMeta}>
              {t('doctor.split', { count: f.value ?? 0, songs: f.songs.length })}
            </span>
            <span className={styles.where}>{s.where.slice(0, s.where.lastIndexOf('/') + 1)}</span>
          </span>
          <Select
            label={t('doctor.albumArtist')}
            value={choice ?? albumArtist(f)}
            options={f.choices.map((c) => ({ value: c, label: c }))}
            onChange={(c) => {
              useDoctor.setState((st) => ({ choice: { ...st.choice, [f.key]: c } }));
            }}
          />
        </div>
      );
    case 'art':
      return (
        <span className={styles.song}>
          <span className={styles.songTitle}>{s.album}</span>
          <span className={styles.songMeta}>
            {[
              s.albumArtist,
              t('doctor.songs', { count: f.songs.length }),
              f.value === null ? t('doctor.noCover') : t('doctor.coverPx', { px: f.value }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span className={styles.note} data-state={f.edits.length > 0 ? 'fix' : 'none'}>
            {f.edits.length > 0 ? t('doctor.betterCover') : t('doctor.noBetterCover')}
            {f.edits.length === 0 && <EditTags ids={f.songs.map((x) => x.id)} />}
          </span>
        </span>
      );
    case 'untagged': {
      const set = f.edits[0]?.set;
      return (
        <span className={styles.song}>
          <span className={styles.songTitle}>{s.where}</span>
          <span className={styles.note} data-state={set ? 'fix' : 'none'}>
            {set
              ? t('doctor.fromName', { artist: set.artists?.[0] ?? '', title: set.title ?? '' })
              : t(s.taggable ? 'doctor.noName' : 'doctor.untaggable')}
            {!set && s.taggable && <EditTags ids={[s.id]} />}
          </span>
        </span>
      );
    }
    case 'transcode':
      return (
        <div className={styles.group}>
          <Song
            s={s}
            extra={[fmt(s), t('doctor.hf', { db: Math.round(f.value ?? 0) })].join(' · ')}
          />
          <Spectrum trackId={s.id} />
        </div>
      );
    case 'clipping':
      return <Song s={s} extra={t('doctor.clips', { count: f.value ?? 0 })} />;
    case 'missing':
      return (
        <Song
          s={s}
          extra={t('doctor.missingSince', {
            date: new Date(f.value ?? 0).toLocaleDateString(),
          })}
        />
      );
    case 'seekHeader':
      return <Song s={s} extra={fmt(s)} />;
  }
}

function EditTags({ ids }: { ids: number[] }): React.JSX.Element {
  return (
    <Button
      onPress={() => {
        useUi.getState().editTags(ids);
      }}
    >
      {t('menu.editTags')}
    </Button>
  );
}

/** A suspected transcode's spectrogram, drawn by ffmpeg when asked for, with its kHz scale. */
function Spectrum({ trackId }: { trackId: number }): React.JSX.Element {
  const [state, setState] = useState<
    'closed' | 'loading' | 'failed' | { id: string; rate: number }
  >('closed');
  if (state === 'closed' || state === 'failed')
    return (
      <span className={styles.note}>
        <Button
          data-ui="doctor-spectrum-show"
          onPress={() => {
            setState('loading');
            void window.nusic.doctor.spectrum({ trackId }).then((r) => {
              setState(r.ok && r.value ? { id: r.value.id, rate: r.value.sampleRate } : 'failed');
            });
          }}
        >
          {t('doctor.spectrum')}
        </Button>
        {state === 'failed' && (
          <span role="alert" className={styles.failed}>
            <WarningIcon aria-hidden /> {t('doctor.spectrumFailed')}
          </span>
        )}
      </span>
    );
  if (state === 'loading')
    return (
      <span className={styles.note} role="status">
        {t('doctor.spectrumLoading')}
      </span>
    );
  const top = state.rate / 2000;
  const ticks = [0, 5, 10, 15, 20].filter((k) => k <= top);
  return (
    <figure className={styles.spectrum} data-ui="doctor-spectrum">
      <div className={styles.axis} aria-hidden>
        {ticks.map((k) => (
          <span key={k} style={{ bottom: `${String((k / top) * 100)}%` }}>
            {t('doctor.khz', { khz: k })}
          </span>
        ))}
      </div>
      <img
        src={`${SCHEME_MEDIA}://spectrum/${state.id}`}
        alt={t('doctor.spectrumAlt', { khz: Math.round(top) })}
        className={styles.picture}
      />
    </figure>
  );
}

/** What the fix changes, exactly, before it does. */
function Preview(): React.JSX.Element {
  const isOpen = useDoctor((s) => s.preview);
  const check = useDoctor((s) => s.check);
  const findings = useDoctor((s) => s.findings);
  const off = useDoctor((s) => s.off);
  const list = (findings ?? []).filter((f) => !off.has(f.key));
  const p = plan(check, list);
  const songs = new Map(list.flatMap((f) => f.songs.map((s) => [s.id, s])));
  return (
    <Dialog
      isOpen={isOpen}
      onClose={closePreview}
      title={t(`doctor.check.${check}.fix`)}
      ui="doctor-preview"
      wide
    >
      <p className={styles.body}>{t(`doctor.preview.${p.kind}`, { count: size(p) })}</p>
      <ul className={styles.previewList} data-ui="doctor-preview-list">
        {lines(p, songs)
          .slice(0, PREVIEW_LINES)
          .map(([key, text]) => (
            <li key={key}>{text}</li>
          ))}
      </ul>
      {size(p) > PREVIEW_LINES && (
        <p className={styles.hint}>
          {t('doctor.preview.more', { count: size(p) - PREVIEW_LINES })}
        </p>
      )}
      {list.flatMap((f) => f.songs).length > FIX_MAX && (
        <p className={styles.hint}>{t('doctor.preview.cap', { count: FIX_MAX })}</p>
      )}
      <p className={styles.hint}>{t(`doctor.preview.${p.kind}Undo`)}</p>
      <div className={styles.dialogButtons}>
        <Button onPress={closePreview}>{t('dialog.cancel')}</Button>
        <Button
          variant="primary"
          data-ui="doctor-preview-fix"
          isDisabled={size(p) === 0}
          onPress={fix}
        >
          {t(`doctor.check.${check}.fix`)}
        </Button>
      </div>
    </Dialog>
  );
}

function lines(p: Plan, songs: Map<number, DoctorSong>): [string, string][] {
  const where = (id: number): string => songs.get(id)?.where ?? '';
  switch (p.kind) {
    case 'remove':
    case 'remux':
      return p.trackIds.map((id) => [String(id), where(id)]);
    case 'trash':
      return p.items.map((i) => [
        String(i.trackId),
        i.keep === null
          ? where(i.trackId)
          : t('doctor.preview.trashKeep', { file: where(i.trackId), keep: where(i.keep) }),
      ]);
    case 'tags':
      return p.edits.map((e) => {
        const s = e.set;
        const change = e.cover
          ? t('doctor.preview.cover')
          : s.albumArtists
            ? t('doctor.preview.albumArtist', { name: s.albumArtists[0] ?? '' })
            : t('doctor.preview.names', { artist: s.artists?.[0] ?? '', title: s.title ?? '' });
        return [String(e.trackId), `${where(e.trackId)}: ${change}`];
      });
    case 'none':
      return [];
  }
}
