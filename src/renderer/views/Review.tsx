// The review queue (phase-3 §3.3): the songs an import couldn't match with confidence. Each shows
// the playlist's entry beside up to five candidates and why each scored what it did; 1–5 pick,
// Enter accepts, S skips, N goes to the next song, P previews 15 seconds. Thumbnails come through
// the image cache only (ADR-172). The song list is virtualized: an import can leave thousands.
import {
  CheckIcon,
  MinusIcon,
  MusicNotesIcon,
  PlayIcon,
  StopIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { Link } from 'wouter';
import { QUERY_MAX } from '../../shared/find';
import { t } from '../../shared/i18n';
import {
  ACCEPT_MIN,
  reasons,
  type Mark,
  type ReviewCandidate,
  type ReviewItem,
  type ReviewRow,
} from '../../shared/review';
import { formatTime } from '../app/NowPlayingBar';
import { shortcutOf, useKeymap } from '../keymap';
import { useListActions } from '../lists';
import {
  accept,
  acceptAbove,
  choose,
  close,
  next,
  open,
  pick,
  preview,
  searchAgain,
  skip,
  skipNotFound,
  useReview,
} from '../stores/review';
import { Button, Slider, TextField } from '../ui/controls';
import { rowHeight } from './TrackTable';
import styles from './Review.module.css';

const pct = (v: number): number => Math.round(v * 100);
const length = (ms: number | null): string => (ms === null ? '' : formatTime(ms / 1000));

export function Review({ session }: { session: string | null }): React.JSX.Element {
  const rows = useReview((s) => s.rows);
  const total = useReview((s) => s.total);
  const item = useReview((s) => s.item);
  const error = useReview((s) => s.error);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    open(session);
    // The queue's keys work from anywhere in it (ADR-170); focus starts on the view.
    root.current?.focus();
    return close;
  }, [session]);

  return (
    <div ref={root} tabIndex={-1} className={styles.page} data-ui="review-view">
      <header className={styles.head}>
        <h1 className={styles.title}>{t('review.title')}</h1>
        {item && session !== null && (
          <p className={styles.meta}>{t('review.from', { name: item.sessionName })}</p>
        )}
        <p className={styles.body}>{t('review.body')}</p>
        {session !== null && (
          <Link href="/review" className={styles.link ?? ''}>
            {t('review.everyImport')}
          </Link>
        )}
      </header>
      {rows === null ? null : rows.length === 0 ? (
        <p className={styles.body} data-ui="review-empty">
          <strong>{t('review.none')}</strong> {t('review.noneBody')}
        </p>
      ) : (
        <>
          <Bulk rows={rows} total={total} />
          {error && (
            <p className={styles.error} role="alert" data-ui="review-error">
              {t(error)}
            </p>
          )}
          <div className={styles.panes}>
            <Songs rows={rows} />
            {item ? <Song item={item} /> : <div />}
          </div>
        </>
      )}
    </div>
  );
}

/** Accept every song at or above a score, skip every song not found: counted before pressing. */
function Bulk({ rows, total }: { rows: ReviewRow[]; total: number }): React.JSX.Element {
  const min = useReview((s) => s.min);
  const above = rows.filter((r) => r.score !== null && r.score > 0 && r.score >= min).length;
  const missing = rows.filter((r) => r.status === 'not_found').length;
  return (
    <section className={styles.bulk} data-ui="review-bulk" aria-label={t('review.bulk')}>
      <span className={styles.count} role="status">
        {t('review.waiting', { count: total })}
        {total > rows.length && ` ${t('review.listed', { count: rows.length })}`}
      </span>
      <div className={styles.threshold}>
        <span className={styles.atLeast} aria-hidden>
          {t('review.atLeast')}
        </span>
        <Slider
          aria-label={t('review.acceptAbove')}
          minValue={ACCEPT_MIN}
          maxValue={1}
          step={0.01}
          value={min}
          onChange={(v) => {
            useReview.setState({ min: v });
          }}
        />
        <span className={styles.pct}>{t('review.score', { pct: pct(min) })}</span>
      </div>
      <Button data-ui="review-accept-above" isDisabled={above === 0} onPress={acceptAbove}>
        {t('review.acceptAbove', { count: above })}
      </Button>
      <Button data-ui="review-skip-missing" isDisabled={missing === 0} onPress={skipNotFound}>
        {t('review.skipNotFound', { count: missing })}
      </Button>
    </section>
  );
}

/** The songs waiting: a virtualized listbox with one tab stop; arrows move, a click shows one. */
function Songs({ rows }: { rows: ReviewRow[] }): React.JSX.Element {
  const current = useReview((s) => s.current);
  const pane = useRef<HTMLDivElement>(null);
  const [rowH] = useState(() => rowHeight('--queue-row-height'));
  const at = Math.max(
    0,
    rows.findIndex((r) => r.id === current),
  );
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => pane.current,
    estimateSize: () => rowH,
    overscan: 10,
  });
  // The song on screen stays in view, and keeps focus when the list had it.
  useLayoutEffect(() => {
    v.scrollToIndex(at, { align: 'auto' });
    if (pane.current?.contains(document.activeElement))
      pane.current.querySelector<HTMLElement>(`[data-index="${String(at)}"]`)?.focus();
  }, [at, v]);
  const move = (i: number): void => {
    const r = rows[Math.min(rows.length - 1, Math.max(0, i))];
    if (r) choose(r.id);
  };
  // A list for the keymap (listFocus): ← and → don't seek while it has focus.
  useListActions(pane, {
    move: (to) => {
      move({ next: at + 1, previous: at - 1, first: 0, last: rows.length - 1 }[to]);
    },
    hasSelection: () => false,
  });
  const onKeyDown = (e: KeyboardEvent): void => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => {
        move(at + 1);
      },
      ArrowUp: () => {
        move(at - 1);
      },
      Home: () => {
        move(0);
      },
      End: () => {
        move(rows.length - 1);
      },
    };
    const action = keys[e.key];
    if (!action || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    action();
  };
  return (
    <div
      ref={pane}
      role="listbox"
      aria-label={t('review.songs')}
      className={styles.songs}
      data-ui="review-songs"
      onKeyDown={onKeyDown}
    >
      <div className={styles.sizer} style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((it) => {
          const r = rows[it.index];
          if (!r) return null;
          const on = r.id === current;
          return (
            <div
              key={r.id}
              role="option"
              aria-selected={on}
              aria-posinset={it.index + 1}
              aria-setsize={rows.length}
              tabIndex={it.index === at ? 0 : -1}
              data-index={it.index}
              data-ui="review-song"
              data-state={on ? 'current' : r.status}
              className={styles.song}
              style={{ transform: `translateY(${String(it.start)}px)` }}
              onClick={() => {
                choose(r.id);
              }}
            >
              <span className={styles.songText}>
                <span className={styles.songTitle}>{r.title}</span>
                <span className={styles.songArtists}>{r.artists.join(', ')}</span>
              </span>
              <span className={styles.songScore} data-state={r.status}>
                {r.status === 'not_found'
                  ? t('review.notFound')
                  : t('review.score', { pct: pct(r.score ?? 0) })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The playlist's entry beside its candidates (phase-3 §3.3). */
function Song({ item }: { item: ReviewItem }): React.JSX.Element {
  const picked = useReview((s) => s.pick);
  const keymap = useKeymap();
  const key = (id: string): string | undefined => shortcutOf(keymap, id);
  const c = item.candidates[picked];
  return (
    <div className={styles.detail} data-ui="review-item" data-state={item.status}>
      <section className={styles.source} aria-labelledby="review-source">
        <h2 id="review-source" className={styles.heading}>
          {t('review.source')}
        </h2>
        <p className={styles.sourceTitle} data-ui="review-source-title">
          {item.title}
        </p>
        <p className={styles.meta}>
          {[item.artists.join(', '), item.album ?? '', length(item.durationMs)]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <div className={styles.actions}>
          <Button
            variant="primary"
            preventFocusOnPress
            isDisabled={!c}
            data-ui="review-accept"
            onPress={accept}
          >
            {t('review.accept')}
            <Kbd keys={key('review.accept')} />
          </Button>
          <Button preventFocusOnPress data-ui="review-skip" onPress={skip}>
            {t('review.skip')}
            <Kbd keys={key('review.skip')} />
          </Button>
          <Button preventFocusOnPress data-ui="review-next" onPress={next}>
            {t('review.next')}
            <Kbd keys={key('review.next')} />
          </Button>
        </div>
        <Search key={item.id} query={item.query} />
      </section>
      <section className={styles.candidates} aria-labelledby="review-candidates">
        <h2 id="review-candidates" className={styles.heading}>
          {t('review.candidates')}
        </h2>
        <p className={styles.visuallyHidden} role="status">
          {c ? t('review.picked', { n: picked + 1, title: c.title }) : ''}
        </p>
        {item.candidates.length === 0 ? (
          <p className={styles.body}>{t('review.noCandidates')}</p>
        ) : (
          <ol className={styles.cards} data-ui="review-candidates">
            {item.candidates.map((x, i) => (
              <Candidate key={x.id} c={x} n={i + 1} picked={i === picked} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/** Focus back on the view, out of the search field (ADR-170). */
const focusView = (): void => {
  document.querySelector<HTMLElement>('[data-ui="review-view"]')?.focus();
};

function Kbd({ keys }: { keys: string | undefined }): React.JSX.Element | null {
  return keys ? <kbd className={styles.kbd}>{keys}</kbd> : null;
}

/** "Search again" in the user's own words; one search, under YouTube's hourly limit. */
function Search({ query: start }: { query: string }): React.JSX.Element {
  const [query, setQuery] = useState(start);
  const searching = useReview((s) => s.searching);
  return (
    <form
      role="search"
      className={styles.search}
      onSubmit={(e) => {
        e.preventDefault();
        focusView(); // the queue's keys work again at once (ADR-170)
        void searchAgain(query);
      }}
    >
      <TextField
        label={t('review.searchField')}
        value={query}
        onChange={setQuery}
        maxLength={QUERY_MAX}
        data-ui="review-search"
      />
      <Button type="submit" isDisabled={query.trim() === '' || searching}>
        {searching ? t('review.searching') : t('review.search')}
      </Button>
      <p className={styles.hint}>{t('review.searchHint')}</p>
    </form>
  );
}

const MARKS: Record<Mark, typeof CheckIcon> = { good: CheckIcon, fair: MinusIcon, bad: XIcon };

function Candidate({
  c,
  n,
  picked,
}: {
  c: ReviewCandidate;
  n: number;
  picked: boolean;
}): React.JSX.Element {
  const thumb = useReview((s) => s.thumbs[c.id] ?? null);
  const previewing = useReview((s) => (s.preview?.candidate === c.id ? s.preview : null));
  return (
    <li className={styles.card} data-ui="review-candidate" data-state={picked ? 'picked' : 'idle'}>
      {/* A press picks without taking focus, so Enter still accepts (ADR-170). */}
      <AriaButton
        preventFocusOnPress
        aria-pressed={picked}
        aria-label={t('review.candidate', { n, title: c.title })}
        className={styles.pick ?? ''}
        onPress={() => {
          focusView(); // out of the search field, so Enter accepts
          pick(n);
        }}
      >
        <span className={styles.n} aria-hidden>
          {n}
        </span>
        <span className={styles.thumb} aria-hidden>
          {thumb ? <img src={thumb} alt="" /> : <MusicNotesIcon />}
        </span>
        <span className={styles.cardBody}>
          <span className={styles.cardTitle}>{c.title}</span>
          <span className={styles.meta}>
            {[c.channel ?? '', length(c.durationMs), t(`find.kind.${c.kind}`)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
        <span className={styles.score} data-ui="review-score">
          {t('review.score', { pct: pct(c.score) })}
        </span>
      </AriaButton>
      <ul className={styles.why} data-ui="review-why">
        {reasons(c.explain).map((r, i) => {
          const Icon = MARKS[r.mark];
          return (
            <li key={i} className={styles.reason} data-state={r.mark}>
              <Icon weight="bold" aria-label={t(`review.mark.${r.mark}`)} role="img" />
              {t(`review.why.${r.key}`, r.params)}
            </li>
          );
        })}
      </ul>
      <Button
        variant="icon"
        preventFocusOnPress
        aria-label={previewing ? t('find.stop') : t('find.preview', { title: c.title })}
        data-ui="review-preview"
        data-state={previewing ? (previewing.playing ? 'playing' : 'loading') : 'idle'}
        onPress={() => {
          preview(n - 1);
        }}
      >
        {previewing ? <StopIcon weight="fill" /> : <PlayIcon weight="fill" />}
      </Button>
    </li>
  );
}
