// The tag editor (phase-4 §4.6): one song or many, the whole album if asked, a case fixer, tags
// from file names, file names from tags and auto-tag. Nothing is written until the preview of
// every change has been shown and Apply pressed; then it is the `tags.apply` command. Files in a
// folder the user watches get one more, native, confirmation from main (ADR-272).
import { ArrowRightIcon } from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import {
  type AcoustidState,
  CASE_STYLES,
  type CaseStyle,
  changes,
  DEFAULT_NAME_PATTERN,
  EDIT_FIELDS,
  type EditField,
  type EditTrack,
  fixValues,
  LOOKUP_MAX,
  namePattern,
  parse,
  renamed,
  show,
  type TagEdit,
  type TagValues,
  withChanges,
} from '../../shared/tag-edit';
import { runCommand } from '../commands';
import { showNotice } from '../stores/notices';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Button, Checkbox, Dialog, Select, TextField } from '../ui/controls';
import styles from './TagEditor.module.css';

/** Row height of the preview, in px (matches .row in the CSS). */
const ROW_H = 28;
const NUMBERS: ReadonlySet<EditField> = new Set([
  'track',
  'trackTotal',
  'disc',
  'discTotal',
  'year',
]);

export function TagEditor(): React.JSX.Element {
  const ids = useUi((s) => s.tagIds);
  const close = useUi((s) => s.closeTags);
  return (
    <Dialog
      isOpen={ids !== null}
      onClose={close}
      title={t('tags.title', { count: ids?.length ?? 0 })}
      ui="tag-editor"
      wide
    >
      {ids && <Editor ids={ids} close={close} />}
    </Dialog>
  );
}

interface Loaded {
  tracks: EditTrack[];
  acoustid: AcoustidState;
}

function Editor({ ids, close }: { ids: number[]; close: () => void }): React.JSX.Element {
  const [albums, setAlbums] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Each track's values as the editor has them now. */
  const [work, setWork] = useState<Map<number, TagValues>>(new Map());
  /** What was typed into a field, until a tool changes the values under it. */
  const [typed, setTyped] = useState<Partial<Record<EditField, string>>>({});
  const [rename, setRename] = useState(false);
  const [step, setStep] = useState<'edit' | 'preview'>('edit');
  const [status, setStatus] = useState('');
  const album = useSetting('library.namingTemplate');
  const singles = useSetting('library.singlesTemplate');

  useEffect(() => {
    let live = true;
    void window.nusic.tags.load({ ids, albums }).then((r) => {
      if (!live) return;
      if (!r.ok) {
        showNotice({ level: 'error', messageKey: r.error.messageKey });
        return;
      }
      setLoaded(r.value);
      setWork((prev) => new Map(r.value.tracks.map((tr) => [tr.id, prev.get(tr.id) ?? tr.values])));
      setTyped({});
    });
    return () => {
      live = false;
    };
  }, [ids, albums]);

  const tracks = useMemo(() => loaded?.tracks ?? [], [loaded]);
  const edits: TagEdit[] = useMemo(
    () =>
      tracks.flatMap((tr) => {
        const v = work.get(tr.id) ?? tr.values;
        const set = tr.writable ? changes(tr.values, v) : {};
        const to = rename ? renamed(tr.rel, v, { album, singles }) : null;
        return Object.keys(set).length > 0 || to ? [{ trackId: tr.id, set, rename: to }] : [];
      }),
    [tracks, work, rename, album, singles],
  );

  const update = (fn: (v: TagValues, tr: EditTrack) => TagValues): void => {
    setWork((prev) => new Map(tracks.map((tr) => [tr.id, fn(prev.get(tr.id) ?? tr.values, tr)])));
    setTyped({});
  };
  /** The field's text when every track has the same value; null when they differ. */
  const common = (f: EditField): string | null => {
    const values = new Set(tracks.map((tr) => show(f, work.get(tr.id) ?? tr.values)));
    return values.size <= 1 ? ([...values][0] ?? '') : null;
  };

  if (step === 'preview')
    return (
      <Preview
        tracks={tracks}
        work={work}
        edits={edits}
        back={() => {
          setStep('edit');
        }}
        apply={() => {
          runCommand('tags.apply', { edits });
          close();
        }}
      />
    );

  const own = tracks.filter((tr) => tr.mode !== 'managed').length;
  const locked = tracks.filter((tr) => !tr.writable).length;
  return (
    <div className={styles.editor}>
      <p className={styles.summary} data-ui="tag-summary">
        {t('tags.summary', { count: tracks.length })}
        {own > 0 && ` ${t('tags.watchedNote', { count: own })}`}
        {locked > 0 && ` ${t('tags.lockedNote', { count: locked })}`}
      </p>
      <Checkbox isSelected={albums} onChange={setAlbums}>
        {t('tags.wholeAlbum')}
      </Checkbox>
      <div className={styles.fields} data-ui="tag-fields">
        {EDIT_FIELDS.map((f) => {
          const same = common(f);
          return (
            <div key={f} className={NUMBERS.has(f) ? styles.small : styles.wide}>
              <TextField
                label={t(`tags.field.${f}`)}
                value={typed[f] ?? same ?? ''}
                {...(same === null ? { placeholder: t('tags.multiple') } : {})}
                isDisabled={loaded === null}
                onChange={(text) => {
                  setTyped({ ...typed, [f]: text });
                  const v = parse(f, text);
                  if (v === undefined) return;
                  setWork(
                    new Map(
                      tracks.map((tr) => [tr.id, { ...(work.get(tr.id) ?? tr.values), [f]: v }]),
                    ),
                  );
                }}
              />
            </div>
          );
        })}
      </div>
      <p className={styles.hint}>{t('tags.listHint')}</p>
      <Tools
        tracks={tracks}
        acoustid={loaded?.acoustid ?? 'no-key'}
        valuesOf={(tr) => work.get(tr.id) ?? tr.values}
        update={update}
        setStatus={setStatus}
      />
      <Checkbox isSelected={rename} onChange={setRename}>
        {t('tags.rename')}
      </Checkbox>
      <p className={styles.status} role="status" data-ui="tag-status">
        {status}
      </p>
      <div className={styles.buttons}>
        <Button onPress={close}>{t('tags.cancel')}</Button>
        <Button
          variant="primary"
          isDisabled={edits.length === 0}
          onPress={() => {
            setStep('preview');
          }}
        >
          {t('tags.preview', { count: edits.length })}
        </Button>
      </div>
    </div>
  );
}

function Tools({
  tracks,
  acoustid,
  valuesOf,
  update,
  setStatus,
}: {
  tracks: EditTrack[];
  acoustid: AcoustidState;
  valuesOf: (tr: EditTrack) => TagValues;
  update: (fn: (v: TagValues, tr: EditTrack) => TagValues) => void;
  setStatus: (s: string) => void;
}): React.JSX.Element {
  const [style, setStyle] = useState<CaseStyle>('title');
  const [pattern, setPattern] = useState(DEFAULT_NAME_PATTERN);
  const [looking, setLooking] = useState(false);
  const autoTag = useSetting('tags.autoTag');
  const matcher = namePattern(pattern);
  return (
    <div className={styles.tools} data-ui="tag-tools">
      <div className={styles.tool}>
        <Select
          label={t('tags.case.label')}
          value={style}
          options={CASE_STYLES.map((value) => ({ value, label: t(`tags.case.${value}`) }))}
          onChange={setStyle}
        />
        <Button
          onPress={() => {
            update((v) => fixValues(v, style));
          }}
        >
          {t('tags.case.apply')}
        </Button>
      </div>
      <div className={styles.tool}>
        <TextField label={t('tags.fromName.label')} value={pattern} onChange={setPattern} />
        <Button
          isDisabled={matcher === null}
          onPress={() => {
            if (!matcher) return;
            update((v, tr) => withChanges(v, matcher(tr.rel)));
            const n = tracks.filter((tr) => matcher(tr.rel)).length;
            setStatus(t('tags.fromName.done', { count: n, total: tracks.length }));
          }}
        >
          {t('tags.fromName.apply')}
        </Button>
      </div>
      <div className={styles.tool}>
        <Button
          isDisabled={!autoTag || looking || tracks.length === 0}
          onPress={() => {
            setLooking(true);
            setStatus(t('tags.auto.looking'));
            // What the editor has now, so tags filled in from file names are looked up.
            const items = tracks
              .slice(0, LOOKUP_MAX)
              .map((tr) => ({ id: tr.id, values: valuesOf(tr) }));
            void window.nusic.tags.lookup({ items }).then((r) => {
              setLooking(false);
              if (!r.ok) {
                setStatus(t(r.error.messageKey));
                return;
              }
              const found = new Map(r.value.proposals.map((p) => [p.trackId, p.set]));
              update((v, tr) => withChanges(v, found.get(tr.id)));
              setStatus(t('tags.auto.done', { count: found.size, total: items.length }));
            });
          }}
        >
          {t('tags.auto.apply')}
        </Button>
        <p className={styles.hint} data-ui="tag-autotag" data-state={autoTag ? acoustid : 'off'}>
          {autoTag ? t(`tags.auto.acoustid.${acoustid}`) : t('tags.auto.off')}
        </p>
      </div>
    </div>
  );
}

type Row =
  | { kind: 'file'; key: string; rel: string }
  | { kind: 'change'; key: string; label: string; from: string; to: string };

function Preview({
  tracks,
  work,
  edits,
  back,
  apply,
}: {
  tracks: EditTrack[];
  work: Map<number, TagValues>;
  edits: TagEdit[];
  back: () => void;
  apply: () => void;
}): React.JSX.Element {
  const byId = new Map(tracks.map((tr) => [tr.id, tr]));
  const rows: Row[] = edits.flatMap((e) => {
    const tr = byId.get(e.trackId);
    if (!tr) return [];
    const now = work.get(tr.id) ?? tr.values;
    const out: Row[] = [{ kind: 'file', key: `f${String(tr.id)}`, rel: tr.rel }];
    for (const f of EDIT_FIELDS)
      if (f in e.set)
        out.push({
          kind: 'change',
          key: `${String(tr.id)}:${f}`,
          label: t(`tags.field.${f}`),
          from: show(f, tr.values),
          to: show(f, now),
        });
    if (e.rename)
      out.push({
        kind: 'change',
        key: `${String(tr.id)}:rename`,
        label: t('tags.fileName'),
        from: tr.rel,
        to: e.rename,
      });
    return out;
  });
  const own = edits.filter((e) => byId.get(e.trackId)?.mode !== 'managed').length;
  const pane = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => pane.current,
    estimateSize: () => ROW_H,
    overscan: 8,
  });
  return (
    <div className={styles.editor}>
      <p className={styles.summary} data-ui="tag-preview-summary">
        {t('tags.previewSummary', { count: edits.length })}
        {own > 0 && ` ${t('tags.previewWatched', { count: own })}`}
      </p>
      <div ref={pane} className={styles.pane} data-ui="tag-preview">
        <div className={styles.sizer} style={{ height: v.getTotalSize() }}>
          {v.getVirtualItems().map((item) => {
            const r = rows[item.index];
            if (!r) return null;
            return (
              <div
                key={r.key}
                className={styles.row}
                data-ui="tag-preview-row"
                data-state={r.kind}
                style={{ transform: `translateY(${String(item.start)}px)` }}
              >
                {r.kind === 'file' ? (
                  <span className={styles.file}>{r.rel}</span>
                ) : (
                  <>
                    <span className={styles.label}>{r.label}</span>
                    <span className={styles.from} data-state={r.from ? 'value' : 'empty'}>
                      {r.from || t('tags.empty')}
                    </span>
                    <ArrowRightIcon aria-hidden />
                    <span className={styles.to} data-state={r.to ? 'value' : 'empty'}>
                      {r.to || t('tags.empty')}
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className={styles.buttons}>
        <Button onPress={back}>{t('tags.back')}</Button>
        <Button variant="primary" onPress={apply} autoFocus>
          {t('tags.apply')}
        </Button>
      </div>
    </div>
  );
}
