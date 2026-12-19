// Stage view (phase-7 §7.1, ADR-440): the playing song over the whole window. The art leads: large,
// and again behind everything, blurred and drifting slowly. Synced lyrics scroll beside it, word
// by word where enhanced LRC timed them. The controls and the pointer hide when idle. Reduced
// motion stops the drift, and so does `stage.drift` (ADR-561); global.css makes every transition
// instant.
import { XIcon } from '@phosphor-icons/react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { artUrl } from '../../shared/covers';
import { t } from '../../shared/i18n';
import { lyricsAt, type LyricLine, type Lyrics } from '../../shared/lyrics';
import { runCommand } from '../commands';
import { usePlayer, useTrack } from '../stores/player';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Art } from '../ui/Art';
import { Button } from '../ui/controls';
import { SWAP_HOLD_MS, useHeld } from '../ui/motion';
import { Visualizer } from '../viz/Visualizer';
import { positionMs, useLyrics } from './Lyrics';
import { Controls } from './NowPlayingBar';
import { Skin } from './Skin';
import styles from './Stage.module.css';

/** Where focus was when Stage opened, read before the app below goes inert; it goes back there. */
let returnFocus: Element | null = null;

/** Opens or closes Stage view (its commands' handlers). */
export function setStage(open: boolean): void {
  if (open && !useUi.getState().stage) returnFocus = document.activeElement;
  useUi.getState().setStage(open);
}

export function Stage(): React.JSX.Element {
  const id = usePlayer((s) => s.queue.current);
  const track = useTrack(id);
  const lyrics = useLyrics(id)?.lyrics ?? null;
  const announcement = usePlayer((s) => s.announcement);
  const idle = useIdle();
  const root = useRef<HTMLElement>(null);
  // Focus moves in (the rest of the app is inert meanwhile), and back to where it was after.
  useEffect(() => {
    root.current?.focus();
    return () => {
      if (returnFocus instanceof HTMLElement) returnFocus.focus();
      returnFocus = null;
    };
  }, []);
  const leave = (): void => {
    runCommand('view.closeStage', {});
  };
  // The art in front changes no faster than the backdrop, and the last cover stays while the next
  // song's details load (ADR-552).
  const cover = track === undefined ? undefined : (track?.art ?? null);
  const art = useHeld(cover, SWAP_HOLD_MS, null);
  return (
    <section
      ref={root}
      tabIndex={-1}
      className={styles.stage}
      data-ui="stage"
      data-state={idle ? 'idle' : 'active'}
      data-lyrics={lyrics ? (lyrics.synced ? 'synced' : 'plain') : 'none'}
      aria-label={t('stage.label')}
    >
      <Backdrop hash={cover} />
      <header className={styles.top}>
        <span className={styles.chrome}>
          <Button
            variant="icon"
            aria-label={t('stage.close')}
            data-ui="stage-close"
            onPress={leave}
          >
            <XIcon />
          </Button>
        </span>
      </header>
      <div className={styles.body}>
        <div className={styles.now}>
          <div className={styles.art} data-ui="stage-art" onDoubleClick={leave}>
            <Skin hash={art} size={1024} interactive />
          </div>
          <div className={styles.info} data-ui="stage-info">
            {id === null ? (
              <p className={styles.title}>{t('player.nothing')}</p>
            ) : (
              <>
                <p className={styles.title}>
                  {track === undefined ? '' : (track?.title ?? t('player.unknownTrack'))}
                </p>
                <p className={styles.artist}>
                  {track === undefined ? '' : track?.artist || t('player.unknownArtist')}
                </p>
                {track?.album && <p className={styles.album}>{track.album}</p>}
              </>
            )}
          </div>
        </div>
        {id !== null && lyrics?.synced && <Synced key={id} id={id} lines={lyrics.lines} />}
        {lyrics && !lyrics.synced && (
          <div className={styles.plain} data-ui="stage-lyrics" data-state="plain">
            {lyrics.lines.map((l, i) => (
              <p key={i} className={styles.plainLine}>
                {l.text}
              </p>
            ))}
          </div>
        )}
      </div>
      <footer className={styles.bottom}>
        <div className={`${styles.controls} ${styles.chrome}`} data-ui="stage-controls">
          <Controls place="stage" hidden={idle} />
        </div>
        <UpNext />
      </footer>
      {/* The bar's live region is inert under Stage (architecture.md §11). */}
      <div className={styles.srOnly} aria-live="polite" data-ui="stage-announcer">
        {announcement}
      </div>
    </section>
  );
}

/**
 * Idle after `stage.idleSeconds` without a pointer move, press, wheel or key (0: never). CSS keeps
 * the chrome while the pointer is on it or a key moved focus into it.
 */
function useIdle(): boolean {
  const seconds = useSetting('stage.idleSeconds');
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (seconds === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = (): void => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        setIdle(true);
      }, seconds * 1000);
    };
    timer = setTimeout(() => {
      setIdle(true);
    }, seconds * 1000);
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const;
    for (const e of events) window.addEventListener(e, wake, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, wake, { capture: true });
    };
  }, [seconds]);
  return seconds > 0 && idle;
}

/**
 * The art blurred behind everything, drifting; the next cover (or the glow of the accent, for a
 * song without one) fades in over the last. Nothing ever cuts (security.md §8): a layer goes only
 * once the one over it has faded in, and a skip meanwhile waits for that and for the hold, so the
 * backdrop changes under 2 Hz however fast songs change. `undefined` (the song is loading) keeps
 * what shows. The 64 px thumbnail is plenty under the blur and cheap to decode.
 */
function Backdrop({ hash }: { hash: string | null | undefined }): React.JSX.Element {
  const drift = useSetting('stage.drift');
  const [layers, setLayers] = useState(() => [{ key: 0, hash: hash ?? null }]);
  const top = layers[layers.length - 1] ?? { key: 0, hash: null };
  // The newest layer whose hold has passed.
  const [free, setFree] = useState(-1);
  if (layers.length === 1 && free === top.key && hash !== undefined && hash !== top.hash) {
    setLayers([top, { key: top.key + 1, hash }]);
  }
  useEffect(() => {
    const key = top.key;
    const timer = setTimeout(() => {
      setFree(key);
    }, SWAP_HOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [top.key]);
  // The layer under the newest goes once the newest has faded in: at once when there is no fade
  // (reduced motion, or a stylesheet that took it away), so the backdrop never sticks.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (layers.length < 2) return;
    const newest = box.current?.lastElementChild;
    const fade = newest
      ?.getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName.includes('fade-in'));
    let live = true;
    const done = (): void => {
      if (live) setLayers((l) => l.slice(-1));
    };
    // And once its cover has loaded (or failed), so the glow never shows between two covers.
    const loaded = newest instanceof HTMLImageElement ? newest.decode() : null;
    void Promise.all([fade?.finished, loaded]).then(done, done);
    return () => {
      live = false;
    };
  }, [layers.length, top.key]);
  return (
    <div
      ref={box}
      className={styles.backdrop}
      data-ui="stage-backdrop"
      data-state={top.hash ? 'art' : 'plain'}
      data-drift={drift ? 'on' : 'off'}
      aria-hidden
    >
      {/* Over the art, under the scrim (ADR-444); first, so the newest layer stays the last child. */}
      <Visualizer place="stage" className={styles.viz} />
      {layers.map((l) =>
        l.hash ? (
          <img
            key={l.key}
            className={styles.layer}
            src={artUrl(l.hash, 64)}
            alt=""
            draggable={false}
          />
        ) : (
          <div key={l.key} className={styles.glow} />
        ),
      )}
    </div>
  );
}

/**
 * The line playing and how many of its timed words are sung, set again at the next line or word
 * rather than every frame: deck reports (every 200 ms while playing) and a timer to the next
 * change.
 */
function useLyricsClock(id: number, lines: readonly LyricLine[]): { line: number; sung: number } {
  const [at, setAt] = useState({ line: -1, sung: 0 });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      clearTimeout(timer);
      const { deck } = usePlayer.getState();
      const here = deck.trackId === id;
      const ms = here ? positionMs() : 0;
      const now = lyricsAt(lines, ms);
      setAt((p) => (p.line === now.line && p.sung === now.sung ? p : now));
      if (here && deck.playing && now.next !== null)
        timer = setTimeout(tick, Math.max(10, (now.next - ms) / deck.speed));
    };
    tick();
    const off = usePlayer.subscribe((s, p) => {
      if (s.deck !== p.deck) tick();
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [id, lines]);
  return at;
}

/**
 * Synced lines, the one playing held a little above the middle. The list moves by a transform, so
 * the scroll is the compositor's; a click on a line plays from it.
 */
function Synced({ id, lines }: { id: number; lines: Lyrics['lines'] }): React.JSX.Element {
  const { line: at, sung } = useLyricsClock(id, lines);
  const list = useRef<HTMLOListElement>(null);
  // A line focused from the keyboard is held in view instead of the one playing.
  const [focused, setFocused] = useState<number | null>(null);
  const shown = focused ?? Math.max(at, 0);
  useLayoutEffect(() => {
    const ol = list.current;
    const box = ol?.parentElement;
    if (!ol || !box) return;
    const place = (): void => {
      const li = ol.children[shown];
      if (!(li instanceof HTMLElement)) return;
      const y = box.clientHeight * 0.42 - li.offsetTop - li.offsetHeight / 2;
      ol.style.transform = `translateY(${String(Math.round(y))}px)`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(box);
    return () => {
      resized.disconnect();
    };
  }, [shown, lines]);
  const indexOf = (el: EventTarget): number =>
    [...(list.current?.children ?? [])].findIndex((li) => li.contains(el as Node));
  return (
    <div className={styles.lyrics} data-ui="stage-lyrics" data-state="synced">
      {/* One tab stop, the playing line; arrows move between lines, as in the lyrics panel. */}
      <ol
        ref={list}
        className={styles.lines}
        aria-label={t('lyrics.lines')}
        onFocus={(e) => {
          // Not after a click: the lyrics keep following the song.
          if (e.target.matches(':focus-visible')) setFocused(indexOf(e.target));
        }}
        onBlur={() => {
          setFocused(null);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          const items = [...(list.current?.querySelectorAll('button') ?? [])];
          const from = items.findIndex((b) => b === document.activeElement);
          items[Math.max(0, from + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {lines.map((l, i) => (
          <Line
            key={i}
            line={l}
            state={i === at ? 'active' : i < at ? 'past' : 'next'}
            sung={i < at ? Infinity : i === at ? sung : 0}
            stop={i === Math.max(at, 0)}
          />
        ))}
      </ol>
    </div>
  );
}

/** One line; only the lines whose state changed render again, so long lyrics stay cheap. */
const Line = memo(function Line({
  line,
  state,
  sung,
  stop,
}: {
  line: LyricLine;
  state: 'active' | 'past' | 'next';
  sung: number;
  stop: boolean;
}): React.JSX.Element {
  return (
    <li
      className={styles.line}
      data-ui="stage-lyrics-line"
      data-state={state}
      aria-current={state === 'active' || undefined}
    >
      <button
        type="button"
        tabIndex={stop ? 0 : -1}
        className={styles.lineButton}
        onClick={() => {
          runCommand('player.seek', { to: (line.ms ?? 0) / 1000 });
        }}
      >
        {line.words
          ? line.words.map((w, j) => (
              <span
                key={j}
                className={styles.word}
                data-ui="stage-lyrics-word"
                data-state={j < sung ? 'sung' : 'waiting'}
              >
                {w.text}
              </span>
            ))
          : line.text}
      </button>
    </li>
  );
});

/** The next song, small, in the corner. */
function UpNext(): React.JSX.Element | null {
  const next = usePlayer((s) => (s.queue.manual[0] ?? s.queue.upcoming[0])?.trackId ?? null);
  const track = useTrack(next);
  // Nothing until the song is read: no label over an empty title.
  if (next === null || !track) return null;
  return (
    <aside className={styles.upNext} data-ui="stage-up-next" aria-label={t('stage.upNext')}>
      <Art hash={track.art} size={64} className={styles.upNextArt ?? ''} />
      <div className={styles.upNextText}>
        <span className={styles.upNextLabel}>{t('stage.upNext')}</span>
        <span className={styles.upNextTitle}>{track.title}</span>
        <span className={styles.upNextArtist}>{track.artist}</span>
      </div>
    </aside>
  );
}
