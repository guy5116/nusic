import { MusicNotesIcon, XIcon } from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { fromTool } from '../../shared/downloads';
import { t } from '../../shared/i18n';
import { MAX_LINKS, siteOf, type ChosenOptions, type Preview } from '../../shared/import';
import { PLAYLIST_NAME_MAX } from '../../shared/library';
import { uploadsOf } from '../../shared/linked';
import { parseTemplate, previewPath, templateFor, type TrackInfo } from '../../shared/naming';
import { runCommand } from '../commands';
import { useNewestJob } from '../stores/downloads';
import {
  addLinks,
  lookUp,
  pick,
  removeCard,
  sendsAway,
  useImports,
  type Card,
} from '../stores/imports';
import { usePlaylists } from '../stores/playlists';
import { setSetting, useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import {
  Button,
  Checkbox,
  Choice,
  Dialog,
  Select,
  Switch,
  TextAreaField,
  TextField,
} from '../ui/controls';
import { Details, FixButtons, FixHint, JobRow } from '../views/Downloads';
import { formatTime } from './NowPlayingBar';
import styles from './ImportSheet.module.css';

/**
 * Import (phase-2 §2.5): paste links, look them up into preview cards, pick a playlist's entries,
 * set this import's options, and download. A link from outside or dropped on the window is only
 * shown until the user looks it up, which main confirms natively first (security.md §4). The
 * newest download shows here; the rest are in the Downloads view.
 */
export function ImportSheet(): React.JSX.Element {
  const open = useUi((s) => s.importOpen);
  const close = useUi((s) => s.closeImport);
  return (
    <Dialog isOpen={open} onClose={close} title={t('import.sheet.title')} ui="import-sheet" wide>
      <ImportBody close={close} />
    </Dialog>
  );
}

function ImportBody({ close }: { close: () => void }): React.JSX.Element {
  const cards = useImports((s) => s.cards);
  const job = useNewestJob();
  const [text, setText] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const [template, setTemplate] = useState('');
  const addToPlaylist = useSetting('downloads.addToPlaylist');
  const [playlist, pickPlaylist] = useState<string>(addToPlaylist ? 'new' : 'none');
  const setPlaylist = (v: string): void => {
    pickPlaylist(v);
    // None or New is the next import's default too; a particular playlist is this import's.
    if (v === 'none' || v === 'new') setSetting('downloads.addToPlaylist', v === 'new');
  };
  const format = useSetting('downloads.format');
  const mp3Quality = useSetting('downloads.mp3Quality');
  const rootId = useSetting('downloads.destination');
  const splitChapters = useSetting('downloads.splitChapters');
  const musicbrainz = useSetting('downloads.musicbrainz');
  const sponsorblock = useSetting('downloads.sponsorblock');
  const ready = cards.filter((c): c is Card & { preview: Preview } => c.preview !== null);
  const picked = ready.reduce((n, c) => n + (c.preview.count === null ? 1 : c.picked.size), 0);
  const badTemplate = template.trim() !== '' && parseTemplate(template.trim()) === null;

  const look = async (): Promise<void> => {
    setRefused(null);
    // Each word is a link; main screens it and says why one can't be imported.
    const links = text.split(/\s+/u).filter(Boolean).slice(0, MAX_LINKS);
    if (links.length === 0) return;
    setText('');
    addLinks(links, 'typed');
    const shown = useImports.getState().cards;
    // A card already looked up isn't looked up again (each costs a request to the site).
    for (const link of links.filter((l) => shown.find((c) => c.link === l)?.state !== 'ready')) {
      const code = await lookUp(link);
      if (sendsAway(code)) {
        close();
        return;
      }
    }
  };

  const download = async (): Promise<void> => {
    setRefused(null);
    const options: ChosenOptions = {
      format,
      mp3Quality,
      rootId,
      template: template.trim() || null,
      splitChapters,
      musicbrainz,
      sponsorblock,
    };
    for (const c of ready) {
      const p = c.preview;
      const entries = p.entries.filter((e) => c.picked.has(e.url)).map((e) => e.url);
      const list = p.count !== null;
      if (list && entries.length === 0) continue;
      const r = await window.nusic.commands.dispatch({
        id: 'downloads.start',
        args: {
          url: p.url,
          ...(list ? { entries } : {}),
          options: {
            ...options,
            // "New" makes one per playlist link, named after it; a single song joins none.
            playlist:
              playlist === 'none' || (playlist === 'new' && !list)
                ? null
                : playlist === 'new'
                  ? { name: p.title.slice(0, PLAYLIST_NAME_MAX) }
                  : { id: Number(playlist) },
          },
        },
        origin: 'menu',
      });
      if (r.ok) {
        removeCard(c.link);
        continue;
      }
      if (sendsAway(r.error.code)) {
        close();
        return;
      }
      setRefused(r.error.messageKey);
      return;
    }
  };

  return (
    <>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void look();
        }}
      >
        <TextAreaField
          label={t('import.sheet.source')}
          placeholder={t('import.sheet.placeholder')}
          value={text}
          onChange={setText}
          rows={2}
          autoFocus
          data-ui="import-url-field"
          onKeyDown={(e) => {
            // Enter looks up; Shift+Enter starts another line. React Aria stops every key here
            // unless told otherwise, and Escape must still close the sheet.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void look();
            } else e.continuePropagation();
          }}
        />
        <Button
          variant={ready.length > 0 ? 'quiet' : 'primary'}
          type="submit"
          isDisabled={!text.trim()}
        >
          {t('import.sheet.lookUp')}
        </Button>
      </form>

      {cards.length > 0 ? (
        <ul className={styles.cards} data-ui="import-cards">
          {cards.map((c) => (
            <ImportCard
              key={c.link}
              card={c}
              onLookUp={() => {
                void lookUp(c.link).then((code) => {
                  if (sendsAway(code)) close();
                });
              }}
              onAway={close}
            />
          ))}
        </ul>
      ) : (
        <p className={styles.notice}>{t('import.sheet.notice')}</p>
      )}

      {ready.length > 0 && (
        <section className={styles.options} data-ui="import-options">
          <FormatChoice />
          <Destination />
          <Naming
            template={template}
            setTemplate={setTemplate}
            bad={badTemplate}
            card={ready[0]?.preview ?? null}
          />
          <PlaylistChoice value={playlist} onChange={setPlaylist} />
          <div className={styles.switches}>
            {ready.some((c) => c.preview.chapters > 1) && (
              <Switch
                isSelected={splitChapters}
                onChange={(v) => {
                  setSetting('downloads.splitChapters', v);
                }}
              >
                {t('set.splitChapters.label')}
              </Switch>
            )}
            <Switch
              isSelected={musicbrainz}
              onChange={(v) => {
                setSetting('downloads.musicbrainz', v);
              }}
            >
              {t('set.musicbrainz.label')}
            </Switch>
            <p className={styles.hint}>{t('set.musicbrainz.desc')}</p>
            <Switch
              isSelected={sponsorblock}
              onChange={(v) => {
                setSetting('downloads.sponsorblock', v);
              }}
            >
              {t('set.sponsorblock.label')}
            </Switch>
            <p className={styles.hint}>{t('set.sponsorblock.desc')}</p>
          </div>
        </section>
      )}

      {refused && (
        <p className={styles.error} role="alert" data-ui="import-refused">
          {t(refused)}
        </p>
      )}
      {job && (
        <section className={styles.job} data-ui="download-job" data-state={job.status}>
          <JobRow job={job} announce away={close} />
        </section>
      )}
      <div className={styles.actions}>
        {ready.length > 0 && (
          <>
            <Button
              variant="primary"
              isDisabled={picked === 0 || badTemplate}
              onPress={() => void download()}
            >
              {t('import.sheet.download')}
            </Button>
            <span className={styles.count}>{t('import.sheet.picked', { count: picked })}</span>
          </>
        )}
        <Button onPress={close}>{t('import.sheet.cancel')}</Button>
        <Link href="/downloads" className={styles.all ?? ''} onClick={close}>
          {t('download.all')}
        </Link>
        <Link href="/imports" className={styles.all ?? ''} onClick={close}>
          {t('import.files.fromSheet')}
        </Link>
      </div>
    </>
  );
}

type Saved = 'mp3-v0' | 'mp3-v2' | 'mp3-320' | 'original';

/**
 * What downloads are saved as (phase-2 §2.4). The sheet's choices are the defaults for the next
 * import too, kept in their settings until the settings view arrives (6.6, ADR-136).
 */
function FormatChoice(): React.JSX.Element {
  const format = useSetting('downloads.format');
  const quality = useSetting('downloads.mp3Quality');
  return (
    <Choice<Saved>
      label={t('import.format.label')}
      ui="import-format"
      value={format === 'original' ? 'original' : `mp3-${quality}`}
      options={[
        { value: 'mp3-v0', label: t('import.format.v0') },
        { value: 'mp3-v2', label: t('import.format.v2') },
        { value: 'mp3-320', label: t('import.format.320') },
        { value: 'original', label: t('import.format.original') },
      ]}
      description={t('import.format.hint')}
      onChange={(v) => {
        if (v === 'original') {
          setSetting('downloads.format', 'original');
          return;
        }
        setSetting('downloads.format', 'mp3');
        setSetting('downloads.mp3Quality', v === 'mp3-v0' ? 'v0' : v === 'mp3-v2' ? 'v2' : '320');
      }}
    />
  );
}

/** The managed folder to file into, when there is more than one. */
function Destination(): React.JSX.Element | null {
  const chosen = useSetting('downloads.destination');
  const [roots, setRoots] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    void window.nusic.library.roots({}).then((r) => {
      if (r.ok) setRoots(r.value.roots.filter((x) => x.mode === 'managed'));
    });
  }, []);
  const first = roots[0];
  if (!first || roots.length < 2) return null;
  const value = String(roots.find((r) => r.id === chosen)?.id ?? first.id);
  return (
    <Select
      label={t('set.destination.label')}
      ui="import-destination"
      value={value}
      options={roots.map((r) => ({ value: String(r.id), label: r.name }))}
      onChange={(v) => {
        setSetting('downloads.destination', Number(v));
      }}
    />
  );
}

/** This import's naming template, with the path the first card's file would get. */
function Naming({
  template,
  setTemplate,
  bad,
  card,
}: {
  template: string;
  setTemplate: (s: string) => void;
  bad: boolean;
  card: Preview | null;
}): React.JSX.Element {
  const album = useSetting('library.namingTemplate');
  const singles = useSetting('library.singlesTemplate');
  const format = useSetting('downloads.format');
  const split = useSetting('downloads.splitChapters');
  const first = card?.entries[0];
  const info: TrackInfo | null =
    (split ? card?.chapterTags : null) ??
    card?.tags ??
    (first
      ? {
          title: first.title,
          artists: card.uploader ? [card.uploader] : [],
          album: null,
          albumArtists: [],
          track: null,
          trackTotal: null,
          disc: null,
          discTotal: null,
          year: null,
          genres: [],
        }
      : null);
  const used = template.trim() || (info ? templateFor(info, album, singles) : album);
  return (
    <div className={styles.naming}>
      <TextField
        label={t('import.options.naming')}
        placeholder={t('import.options.namingDefault')}
        value={template}
        onChange={setTemplate}
        data-ui="import-template"
      />
      <p className={bad ? styles.error : styles.hint} data-ui="import-naming-preview">
        {bad
          ? t('import.options.badTemplate')
          : info
            ? t('import.options.preview', {
                path: previewPath(info, used, format === 'mp3' ? 'mp3' : '*'),
              })
            : t('import.options.namingHint')}
      </p>
    </div>
  );
}

/** Add this import's tracks to a playlist: none, a new one per link, or one that exists. */
function PlaylistChoice({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}): React.JSX.Element {
  const lists = usePlaylists((s) => s.list);
  return (
    <Select
      label={t('import.options.playlist')}
      ui="import-playlist"
      value={value}
      options={[
        { value: 'none', label: t('import.options.playlistNone') },
        { value: 'new', label: t('import.options.playlistNew') },
        ...lists
          .filter((p) => p.kind !== 'smart')
          .map((p) => ({ value: String(p.id), label: p.name })),
      ]}
      onChange={onChange}
    />
  );
}

function ImportCard({
  card,
  onLookUp,
  onAway,
}: {
  card: Card;
  onLookUp: () => void;
  /** A fix opened another view: the sheet gets out of the way. */
  onAway: () => void;
}): React.JSX.Element {
  const p = card.preview;
  const follow = p && p.count !== null ? (uploadsOf(p.url) ?? uploadsOf(card.link)) : null;
  const meta = p
    ? [
        t(`download.site.${p.source}`),
        p.uploader,
        p.durationS === null ? null : formatTime(p.durationS),
        p.count === null ? null : t('import.card.items', { count: p.count }),
        p.chapters > 1 ? t('import.card.chapters', { count: p.chapters }) : null,
      ].filter((x): x is string => !!x)
    : [];
  return (
    <li className={styles.card} data-ui="import-card" data-state={card.state}>
      <div className={styles.thumb} aria-hidden>
        {p?.thumb ? <img src={p.thumb} alt="" /> : <MusicNotesIcon />}
      </div>
      <div className={styles.body}>
        <p className={styles.title}>{p?.title ?? card.link}</p>
        {meta.length > 0 && <p className={styles.meta}>{meta.join(' · ')}</p>}
        <div className={styles.badges}>
          {p?.inLibrary && (
            <span className={styles.badge} data-ui="import-badge" data-state="in-library">
              {t('import.card.inLibrary')}
            </span>
          )}
          {p?.experimental && (
            <span className={styles.badge} data-ui="import-badge" data-state="experimental">
              {t('import.card.experimental')}
            </span>
          )}
        </div>
        {card.state === 'waiting' && (
          <p className={styles.hint}>{t(`import.card.waiting.${card.from}`)}</p>
        )}
        {card.state === 'looking' && <p className={styles.hint}>{t('import.card.looking')}</p>}
        {card.state === 'failed' && (
          <>
            <p className={styles.error} role="alert" data-ui="import-refused">
              {t(card.error?.messageKey ?? 'error.internal')}
            </p>
            {card.error && (
              <>
                <FixHint
                  code={card.error.code}
                  source={siteOf(card.link)}
                  card
                  className={styles.hint}
                />
                <div className={styles.fixes} data-ui="import-fixes">
                  <FixButtons
                    code={card.error.code}
                    retry={onLookUp}
                    retryKey="import.card.lookAgain"
                    away={onAway}
                  />
                  {/* yt-dlp ran, or would have: its output and the debug report (§2.7). */}
                  {fromTool(card.error.code) && <Details of={{ link: card.link }} />}
                </div>
              </>
            )}
          </>
        )}
        {p && p.skipped > 0 && (
          <p className={styles.hint}>{t('import.card.skipped', { count: p.skipped })}</p>
        )}
        {p && p.entries.length > 0 && <Entries card={card} preview={p} />}
      </div>
      <div className={styles.cardActions}>
        {card.state === 'waiting' && (
          <Button variant="primary" onPress={onLookUp}>
            {t('import.card.lookUp')}
          </Button>
        )}
        {/* A channel's or an artist's uploads from now on, in a linked playlist (phase-3 §3.6). */}
        {follow !== null && (
          <Button
            onPress={() => {
              runCommand('import.follow', { url: follow });
              removeCard(card.link);
              onAway();
            }}
          >
            {t('import.card.follow')}
          </Button>
        )}
        <Button
          variant="icon"
          aria-label={t('import.card.remove')}
          onPress={() => {
            removeCard(card.link);
          }}
        >
          <XIcon />
        </Button>
      </div>
    </li>
  );
}

/** Row height of a playlist entry, in px (matches .entry in the CSS). */
const ENTRY_H = 32;

/** A playlist's entries to pick from; up to 5,000, so only the visible rows render. */
function Entries({ card, preview }: { card: Card; preview: Preview }): React.JSX.Element {
  const pane = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: preview.entries.length,
    getScrollElement: () => pane.current,
    estimateSize: () => ENTRY_H,
    overscan: 8,
  });
  const all = preview.entries.map((e) => e.url);
  return (
    <div className={styles.entries} data-ui="import-entries">
      <div className={styles.entriesBar}>
        <span>
          {t('import.entries.picked', { count: card.picked.size, total: preview.entries.length })}
        </span>
        <Button
          onPress={() => {
            pick(card.link, all, true);
          }}
        >
          {t('import.entries.all')}
        </Button>
        <Button
          onPress={() => {
            pick(card.link, all, false);
          }}
        >
          {t('import.entries.none')}
        </Button>
      </div>
      <div ref={pane} className={styles.entryPane} data-ui="import-entry-list">
        <div className={styles.entrySizer} style={{ height: v.getTotalSize() }}>
          {v.getVirtualItems().map((row) => {
            const e = preview.entries[row.index];
            if (!e) return null;
            return (
              <div
                key={e.url}
                className={styles.entry}
                data-ui="import-entry"
                data-state={e.inLibrary ? 'in-library' : 'new'}
                style={{ transform: `translateY(${String(row.start)}px)` }}
              >
                <Checkbox
                  isSelected={card.picked.has(e.url)}
                  onChange={(on) => {
                    pick(card.link, [e.url], on);
                  }}
                >
                  <span className={styles.entryTitle}>{e.title}</span>
                </Checkbox>
                {e.inLibrary && (
                  <span className={styles.badge} data-ui="import-badge" data-state="in-library">
                    {t('import.card.inLibrary')}
                  </span>
                )}
                {e.durationS !== null && (
                  <span className={styles.duration}>{formatTime(e.durationS)}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
