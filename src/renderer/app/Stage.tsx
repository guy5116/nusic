// Stage view (phase-7 §7.1, ADR-440): the playing song over the whole window. The art leads: large,
// and again behind everything, blurred and drifting slowly. Synced lyrics scroll beside it, word
// by word where enhanced LRC timed them. The controls and the pointer hide when idle. Reduced
// motion stops the drift; global.css makes every transition instant.
import { XIcon } from '@phosphor-icons/react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { artUrl } from '../../shared/covers';
import { t } from '../../shared/i18n';
import { lyricsAt, type LyricLine, type Lyrics } from '../../shared/lyrics';
import { runCommand } from '../commands';
import { usePlayer, useTrack } from '../stores/player';
import { useSetting } from '../stores/settings';
import { Art } from '../ui/Art';
import { Button } from '../ui/controls';
import { positionMs, useLyrics } from './Lyrics';
import { Controls } from './NowPlayingBar';
import styles from './Stage.module.css';

export function Stage(): React.JSX.Element {
  const id = usePlayer((s) => s.queue.current);
  const track = useTrack(id);
  const lyrics = useLyrics(id)?.lyrics ?? null;
  const idle = useIdle();
  const root = useRef<HTMLElement>(null);
  // Focus moves in (the rest of the app is inert meanwhile), and back to where it was after.
  useEffect(() => {
    const before = document.activeElement;
    root.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  const leave = (): void => {
    runCommand('view.closeStage', {});
  };
  const art = track?.art ?? null;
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
      <Backdrop hash={art} />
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
            <Art hash={art} size={1024} />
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
          <Controls />
        </div>
        <UpNext />
      </footer>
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
 * The art blurred behind everything, drifting; the next cover fades in over the last. Without a
 * cover, a glow of the accent. The 64 px thumbnail is plenty under the blur and cheap to decode.
 */
function Backdrop({ hash }: { hash: string | null }): React.JSX.Element {
  const [layers, setLayers] = useState<string[]>(hash ? [hash] : []);
  const [shown, setShown] = useState(hash);
  if (hash !== shown) {
    setShown(hash);
    setLayers((l) => (hash ? [...l.filter((x) => x !== hash).slice(-1), hash] : []));
  }
  return (
    <div
      className={styles.backdrop}
      data-ui="stage-backdrop"
      data-state={hash ? 'art' : 'plain'}
      aria-hidden
    >
      {layers.map((h, i) => (
        <img
          key={h}
          className={styles.layer}
          src={artUrl(h, 64)}
          alt=""
          draggable={false}
          // Once the newest has faded in, the one under it goes.
          onAnimationEnd={
            i === layers.length - 1
              ? () => {
                  setLayers([h]);
                }
              : undefined
          }
        />
      ))}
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
  useLayoutEffect(() => {
    const ol = list.current;
    const box = ol?.parentElement;
    if (!ol || !box) return;
    const place = (): void => {
      const li = ol.children[Math.max(at, 0)];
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
  }, [at, lines]);
  return (
    <div className={styles.lyrics} data-ui="stage-lyrics" data-state="synced">
      <ol ref={list} className={styles.lines} aria-label={t('lyrics.lines')}>
        {lines.map((l, i) => (
          <Line
            key={i}
            line={l}
            state={i === at ? 'active' : i < at ? 'past' : 'next'}
            sung={i < at ? Infinity : i === at ? sung : 0}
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
}: {
  line: LyricLine;
  state: 'active' | 'past' | 'next';
  sung: number;
}): React.JSX.Element {
  return (
    <li className={styles.line} data-ui="stage-lyrics-line" data-state={state}>
      <button
        type="button"
        tabIndex={-1}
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
  if (next === null) return null;
  return (
    <aside className={styles.upNext} data-ui="stage-up-next" aria-label={t('stage.upNext')}>
      <Art hash={track?.art ?? null} size={64} className={styles.upNextArt ?? ''} />
      <div className={styles.upNextText}>
        <span className={styles.upNextLabel}>{t('stage.upNext')}</span>
        <span className={styles.upNextTitle}>{track?.title ?? ''}</span>
        <span className={styles.upNextArtist}>{track?.artist ?? ''}</span>
      </div>
    </aside>
  );
}
