// Import playlists (phase-3 §3.1, §3.2): a playlist file or a pasted list becomes a draft in main;
// the user picks which playlists to keep, or a CSV's columns, and confirms. Each becomes a
// playlist that fills in as its entries are matched against the library (ADR-151); when asked,
// the songs the library lacks are then looked for on YouTube, and the ones found with confidence
// can be downloaded from here (ADR-160). The rest wait in the review queue (3.3). Nothing in a
// file is opened or fetched (security.md threat 19).
import { FileArrowUpIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { i18n, t } from '../../shared/i18n';
import { PLAYLIST_NAME_MAX } from '../../shared/library';
import {
  API_FORMATS,
  CSV_FIELDS,
  PASTE_MAX,
  type CsvField,
  type CsvMapping,
  type Draft,
  type SessionRow,
} from '../../shared/playlist-import';
import { runCommand } from '../commands';
import { useSetting } from '../stores/settings';
import { Button, Checkbox, Select, TextAreaField, TextField } from '../ui/controls';
import { formatDate } from '../ui/format';
import styles from './Imports.module.css';
import { SourceCards } from './Sources';
import { SpotifyCard } from './Spotify';

const dateFormat = new Intl.DateTimeFormat(i18n.language, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function Imports(): React.JSX.Element {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState('');
  const refresh = useCallback(() => {
    void window.nusic.imports.list({}).then((r) => {
      if (!r.ok) return;
      setSessions(r.value.sessions);
      setDraft(r.value.draft);
    });
  }, []);
  useEffect(() => {
    refresh();
    const offs = [
      window.nusic.on('imports.draft', (p) => {
        setDraft(p.draft);
      }),
      window.nusic.on('imports.changed', refresh),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [refresh]);

  return (
    <div className={styles.page} data-ui="imports-view" data-state={draft ? 'draft' : 'idle'}>
      <header className={styles.head}>
        <h1 className={styles.title}>{t('import.files.title')}</h1>
        <p className={styles.body}>{t('import.files.body')}</p>
      </header>

      {draft ? (
        <DraftPanel key={draft.token} draft={draft} />
      ) : (
        <section className={styles.sources}>
          <Button
            variant="primary"
            onPress={() => {
              runCommand('import.chooseFile', {});
            }}
          >
            <FileArrowUpIcon />
            {t('import.files.choose')}
          </Button>
          <form
            className={styles.paste}
            onSubmit={(e) => {
              e.preventDefault();
              runCommand('import.pasteList', { text });
              setText('');
            }}
          >
            <TextAreaField
              label={t('import.files.paste')}
              placeholder={t('import.files.pastePlaceholder')}
              value={text}
              onChange={setText}
              maxLength={PASTE_MAX}
              rows={5}
              data-ui="import-paste"
            />
            <Button type="submit" isDisabled={text.trim() === ''}>
              {t('import.files.read')}
            </Button>
          </form>
          <SpotifyCard />
          <SourceCards className={styles.more ?? ''} />
        </section>
      )}

      <section className={styles.history} aria-labelledby="imports-history">
        <h2 id="imports-history" className={styles.heading}>
          {t('import.files.history')}
        </h2>
        {sessions.length === 0 ? (
          <p className={styles.body}>{t('import.files.noHistory')}</p>
        ) : (
          <ul className={styles.sessions}>
            {sessions.map((s) => (
              <SessionItem key={s.id} session={s} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** What a session's songs came to, the counts that aren't zero. */
const COUNTS = ['owned', 'downloaded', 'auto', 'review', 'missing'] as const;

function SessionItem({ session: s }: { session: SessionRow }): React.JSX.Element {
  const progress = { done: s.total - s.pending, total: s.total };
  const status =
    s.status === 'canceled'
      ? t('import.files.canceled')
      : s.status === 'matching'
        ? t('import.files.matching', progress)
        : [
            ...(s.status === 'searching' ? [t('import.files.searching', progress)] : []),
            ...COUNTS.filter((k) => s[k] > 0).map((k) =>
              t(`import.files.count.${k}`, { count: s[k] }),
            ),
          ].join(' · ');
  return (
    <li className={styles.session} data-ui="import-session" data-state={s.status}>
      <div className={styles.sessionText}>
        <span className={styles.sessionName}>{s.name}</span>
        <span className={styles.sessionMeta}>
          {[
            t(`import.files.format.${s.format}`),
            // A service's session keeps the playlist's URI as its source, for linking (ADR-183).
            ...((API_FORMATS as readonly string[]).includes(s.format)
              ? []
              : [s.source || t('import.files.pastedSource')]),
            formatDate(dateFormat, s.createdAt),
          ].join(' · ')}
        </span>
        <span className={styles.sessionStatus} role="status">
          {t('import.files.songs', { count: s.total })} · {status}
        </span>
      </div>
      {s.auto > 0 && (
        <Button
          data-ui="import-download"
          onPress={() => {
            runCommand('import.download', { id: s.id });
          }}
        >
          {t('import.files.download', { count: s.auto })}
        </Button>
      )}
      {s.review + s.missing > 0 && (
        <Link href={`/review/${s.id}`} className={styles.open ?? ''} data-ui="import-review">
          {t('import.files.review', { count: s.review + s.missing })}
        </Link>
      )}
      {s.playlistId !== null && (
        <Link href={`/playlist/${String(s.playlistId)}`} className={styles.open ?? ''}>
          {t('import.files.open')}
        </Link>
      )}
    </li>
  );
}

const NO_COLUMNS: Cols = { title: null, artist: null, album: null, duration: null, isrc: null };

function DraftPanel({ draft }: { draft: Draft }): React.JSX.Element {
  const [picked, setPicked] = useState(() => new Set(draft.lists.map((_, i) => i)));
  const [name, setName] = useState(draft.lists[0]?.name ?? '');
  const [cols, setCols] = useState<Cols>(() => draft.csv?.mapping ?? NO_COLUMNS);
  const mapping: CsvMapping | null = cols.title === null ? null : { ...cols, title: cols.title };
  const single = draft.lists.length === 1;
  const ready = draft.csv ? mapping !== null : picked.size > 0;
  const [search, setSearch] = useState(useSetting('import.search'));

  const start = (): void => {
    runCommand('import.start', {
      token: draft.token,
      ...(single
        ? name.trim()
          ? { name: name.trim() }
          : {}
        : { lists: [...picked].sort((a, b) => a - b) }),
      ...(mapping ? { mapping } : {}),
      search,
    });
  };

  return (
    <section className={styles.draft} data-ui="import-draft" aria-labelledby="import-draft">
      <h2 id="import-draft" className={styles.heading}>
        {t('import.files.draft')}
        <span className={styles.badge}>{t(`import.files.format.${draft.format}`)}</span>
      </h2>
      <p className={styles.source}>{draft.source || t('import.files.pastedSource')}</p>

      {single ? (
        <div className={styles.single}>
          <TextField
            label={t('import.files.name')}
            value={name}
            onChange={setName}
            maxLength={PLAYLIST_NAME_MAX}
          />
          <ListCounts list={draft.lists[0]} />
        </div>
      ) : (
        <fieldset className={styles.lists}>
          <legend className={styles.legend}>{t('import.files.lists')}</legend>
          {draft.lists.map((l, i) => (
            <div key={i} className={styles.listRow}>
              <Checkbox
                isSelected={picked.has(i)}
                onChange={(on) => {
                  const next = new Set(picked);
                  if (on) next.add(i);
                  else next.delete(i);
                  setPicked(next);
                }}
              >
                {l.name}
              </Checkbox>
              <ListCounts list={l} />
            </div>
          ))}
        </fieldset>
      )}

      {draft.csv && <Columns csv={draft.csv} cols={cols} setCols={setCols} />}

      <div className={styles.search} data-ui="import-search">
        <Checkbox isSelected={search} onChange={setSearch}>
          {t('import.files.search')}
        </Checkbox>
        <p className={styles.hint}>{t('import.files.searchHint')}</p>
      </div>

      <div className={styles.actions}>
        <Button variant="primary" isDisabled={!ready} onPress={start}>
          {single ? t('import.files.start') : t('import.files.startMany', { count: picked.size })}
        </Button>
        <Button
          onPress={() => {
            runCommand('import.discard', {});
          }}
        >
          {t('import.files.discard')}
        </Button>
      </div>
    </section>
  );
}

function ListCounts({ list }: { list: Draft['lists'][number] | undefined }): React.JSX.Element {
  return (
    <span className={styles.counts}>
      {t('import.files.songs', { count: list?.count ?? 0 })}
      {list && list.skipped > 0 && (
        <span className={styles.skipped}>{t('import.files.skipped', { count: list.skipped })}</span>
      )}
    </span>
  );
}

const NONE = 'none';

/** The column screen's picks; Import waits for a title column. */
type Cols = Record<CsvField, number | null>;

/** The column screen: which column holds what, over the file's first rows. */
function Columns({
  csv,
  cols,
  setCols,
}: {
  csv: NonNullable<Draft['csv']>;
  cols: Cols;
  setCols: (c: Cols) => void;
}): React.JSX.Element {
  const header = csv.header.map((h, i) => h || t('import.files.unnamed', { n: i + 1 }));
  const options = [
    { value: NONE, label: t('import.files.none') },
    ...header.map((h, i) => ({ value: String(i), label: h })),
  ];
  return (
    <div className={styles.columns} data-ui="import-columns">
      <h3 className={styles.subheading}>{t('import.files.columns')}</h3>
      <p className={styles.hint}>{t('import.files.columnsHint')}</p>
      <div className={styles.selects}>
        {CSV_FIELDS.map((f) => {
          const col = cols[f];
          return (
            <Select
              key={f}
              ui={`import-column-${f}`}
              label={t(`import.files.column.${f}`)}
              value={col === null ? NONE : String(col)}
              options={options}
              onChange={(v) => {
                setCols({ ...cols, [f]: v === NONE ? null : Number(v) });
              }}
            />
          );
        })}
      </div>
      <div className={styles.sampleBox}>
        <table className={styles.sample} aria-label={t('import.files.sample')}>
          <thead>
            <tr>
              {header.map((h, i) => (
                <th key={i} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {csv.sample.map((row, r) => (
              <tr key={r}>
                {header.map((_, i) => (
                  <td key={i}>{row[i] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
