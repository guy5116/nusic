// The lyrics panel and the tap-to-sync editor (phase-4 §4.7). Lyrics come from files and from
// the network, so they are only ever text here, never markup. The synced view is basic; its
// styling is Phase 7's.
import { PauseIcon, PlayIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import {
  activeLine,
  LRC_MAX_CHARS,
  lrcTime,
  plainLyrics,
  timedLyrics,
  type Lyrics,
  type LyricsView,
} from '../../shared/lyrics';
import { runCommand } from '../commands';
import { motion } from '../theme/engine';
import { PanelPlaceMenu } from './panels';
import { usePlayer } from '../stores/player';
import { setSetting, useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Button, Dialog, Switch, TextAreaField } from '../ui/controls';
import styles from './Lyrics.module.css';

/** When the engine last reported the deck (it does every 200 ms while playing). */
let reportedAt = performance.now();
usePlayer.subscribe((s, prev) => {
  if (s.deck !== prev.deck) reportedAt = performance.now();
});
/** The deck's position in ms, moved on by the time since its last report. */
export function positionMs(): number {
  const { position, playing, speed } = usePlayer.getState().deck;
  return position * 1000 + (playing ? Math.min(performance.now() - reportedAt, 1000) * speed : 0);
}

const scrollTo = (el: Element | null | undefined): void => {
  el?.scrollIntoView({ block: 'center', behavior: motion() === 'full' ? 'smooth' : 'auto' });
};

/** A song's lyrics from main, fetched again when they change or LRCLIB is turned on or off. */
export function useLyrics(id: number | null): LyricsView | undefined {
  const online = useSetting('lyrics.online');
  const offline = useSetting('network.offline');
  const [view, setView] = useState<LyricsView>();
  useEffect(() => {
    if (id === null) return;
    let live = true;
    const load = (): void => {
      void window.nusic.lyrics.get({ trackId: id }).then((r) => {
        if (live && r.ok) setView(r.value);
      });
    };
    load();
    const off = window.nusic.on('lyrics.changed', ({ trackId }) => {
      if (trackId === id) load();
    });
    // A rescan may have read a new .lrc or tag.
    const offScan = window.nusic.on('library.changed', ({ kinds }) => {
      if (kinds.includes('tracks')) load();
    });
    return () => {
      live = false;
      off();
      offScan();
    };
  }, [id, online, offline]);
  return view?.trackId === id ? view : undefined;
}

/** The right panel's lyrics: the playing song's, synced or not. */
export function LyricsPanel(): React.JSX.Element {
  const id = usePlayer((s) => s.queue.current);
  const view = useLyrics(id);
  const lyrics = view?.lyrics ?? null;
  return (
    <div
      className={styles.panel}
      data-ui="lyrics"
      data-state={lyrics ? (lyrics.synced ? 'synced' : 'plain') : 'none'}
    >
      <header className={styles.header}>
        <h2 id="panel-title" className={styles.title}>
          {t('lyrics.title')}
        </h2>
        <Button
          variant="quiet"
          isDisabled={id === null}
          onPress={() => {
            runCommand('lyrics.edit', {});
          }}
        >
          {t('lyrics.edit')}
        </Button>
        <PanelPlaceMenu />
      </header>
      {view?.source && (
        <p className={styles.source} data-ui="lyrics-source">
          {lyrics && !lyrics.synced
            ? t('lyrics.unsynced', { source: t(`lyrics.source.${view.source}`) })
            : t(`lyrics.source.${view.source}`)}
        </p>
      )}
      {id === null ? (
        <p className={styles.empty}>{t('lyrics.nothing')}</p>
      ) : lyrics?.synced ? (
        <Synced id={id} lyrics={lyrics} />
      ) : lyrics ? (
        <div className={styles.plain} data-ui="lyrics-text">
          {lyrics.lines.map((l, i) => (
            <p key={i} className={styles.plainLine}>
              {l.text}
            </p>
          ))}
        </div>
      ) : (
        view && <Missing view={view} />
      )}
    </div>
  );
}

/**
 * Synced lines: the one playing stands out and stays in view; a click, or Enter on a line, plays
 * from it. The list is one tab stop; ↑ and ↓ move between lines.
 */
function Synced({ id, lyrics }: { id: number; lyrics: Lyrics }): React.JSX.Element {
  const ms = usePlayer((s) => (s.deck.trackId === id ? s.deck.position * 1000 : 0));
  const at = activeLine(lyrics.lines, ms);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    scrollTo(list.current?.querySelector('[aria-current="true"]'));
  }, [at]);
  return (
    <ol
      ref={list}
      className={styles.lines}
      aria-label={t('lyrics.lines')}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const items = [...(list.current?.querySelectorAll('button') ?? [])];
        const from = items.findIndex((b) => b === document.activeElement);
        items[Math.max(0, from + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {lyrics.lines.map((l, i) => (
        <li
          key={i}
          data-ui="lyrics-line"
          data-state={i === at ? 'active' : i < at ? 'past' : 'next'}
          aria-current={i === at || undefined}
        >
          <button
            type="button"
            tabIndex={i === Math.max(at, 0) ? 0 : -1}
            className={styles.line}
            onClick={() => {
              runCommand('player.seek', { to: (l.ms ?? 0) / 1000 });
            }}
          >
            {l.text}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** No lyrics: why, and the way to LRCLIB while it is off. */
function Missing({ view }: { view: LyricsView }): React.JSX.Element {
  const message = view.looking
    ? 'lyrics.looking'
    : view.online === 'offline'
      ? 'lyrics.offline'
      : view.failed
        ? 'lyrics.failed'
        : 'lyrics.none';
  return (
    <div className={styles.missing}>
      <p className={styles.empty} role="status">
        {t(message)}
      </p>
      {view.online === 'off' && (
        <div className={styles.online} data-ui="lyrics-online">
          <Switch
            isSelected={false}
            onChange={(on) => {
              setSetting('lyrics.online', on);
            }}
          >
            {t('lyrics.online')}
          </Switch>
          <p className={styles.hint}>{t('lyrics.onlineHint')}</p>
        </div>
      )}
    </div>
  );
}

/** The tap-to-sync editor (`lyrics.edit`): the words, then a tap as each line starts. */
export function LyricsEditor(): React.JSX.Element {
  const id = useUi((s) => s.lyricsEdit);
  const close = (): void => {
    useUi.getState().editLyrics(null);
  };
  return (
    <Dialog
      isOpen={id !== null}
      onClose={close}
      title={t('lyrics.editor.title')}
      ui="lyrics-editor"
    >
      {id !== null && <Editor id={id} close={close} />}
    </Dialog>
  );
}

function Editor({ id, close }: { id: number; close: () => void }): React.JSX.Element {
  const view = useLyrics(id);
  const [text, setText] = useState<string | null>(null);
  const [lines, setLines] = useState<string[] | null>(null);
  const value = text ?? view?.lyrics?.lines.map((l) => l.text).join('\n') ?? '';
  const plain = plainLyrics(value);
  const words = plain?.lines.map((l) => l.text).filter((x) => x !== '') ?? [];
  if (lines !== null)
    return (
      <Tapper
        id={id}
        lines={lines}
        back={() => {
          setLines(null);
        }}
        close={close}
      />
    );
  return (
    <div className={styles.editor}>
      <p className={styles.hint}>{t('lyrics.editor.textHint')}</p>
      <TextAreaField
        label={t('lyrics.editor.text')}
        rows={12}
        maxLength={LRC_MAX_CHARS}
        value={value}
        onChange={setText}
      />
      <div className={styles.buttons}>
        <Button onPress={close}>{t('lyrics.editor.cancel')}</Button>
        <Button
          isDisabled={!plain}
          onPress={() => {
            if (plain) runCommand('lyrics.save', { trackId: id, lyrics: plain });
            close();
          }}
        >
          {t('lyrics.editor.savePlain')}
        </Button>
        <Button
          variant="primary"
          isDisabled={words.length === 0}
          onPress={() => {
            setLines(words);
          }}
        >
          {t('lyrics.editor.start')}
        </Button>
      </div>
    </div>
  );
}

function Tapper({
  id,
  lines,
  back,
  close,
}: {
  id: number;
  lines: string[];
  back: () => void;
  close: () => void;
}): React.JSX.Element {
  const [times, setTimes] = useState<number[]>([]);
  const here = usePlayer((s) => s.deck.trackId === id);
  const playing = usePlayer((s) => s.deck.trackId === id && s.deck.playing);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const done = times.length === lines.length;
  useEffect(() => {
    scrollTo(list.current?.querySelector('[data-state="next"]'));
  }, [times.length]);
  const tap = (): void => {
    if (!here || done) return;
    setTimes([...times, Math.max(Math.round(positionMs()), times[times.length - 1] ?? 0)]);
  };
  return (
    <div ref={root} className={styles.editor}>
      <p className={styles.hint}>
        {t(here ? 'lyrics.editor.tapHint' : 'lyrics.editor.notPlaying')}
      </p>
      <ol ref={list} className={styles.tapLines} aria-label={t('lyrics.lines')}>
        {lines.map((l, i) => {
          const ms = times[i];
          return (
            <li
              key={i}
              className={styles.tapLine}
              data-ui="lyrics-tap-line"
              data-state={i < times.length ? 'timed' : i === times.length ? 'next' : 'waiting'}
            >
              <span className={styles.time}>{ms === undefined ? '' : lrcTime(ms)}</span>
              <span>{l}</span>
            </li>
          );
        })}
      </ol>
      <p className={styles.hint} role="status">
        {t('lyrics.editor.progress', { done: times.length, total: lines.length })}
      </p>
      <div className={styles.buttons}>
        <Button onPress={back}>{t('lyrics.editor.back')}</Button>
        <Button
          isDisabled={times.length === 0}
          onPress={() => {
            setTimes(times.slice(0, -1));
          }}
        >
          {t('lyrics.editor.undo')}
        </Button>
        <Button
          isDisabled={!here}
          onPress={() => {
            setTimes([]);
            runCommand('player.seek', { to: 0 });
          }}
        >
          {t('lyrics.editor.restart')}
        </Button>
        <Button
          variant="icon"
          aria-label={t(playing ? 'player.pause' : 'player.play')}
          onPress={() => {
            runCommand('playback.toggle', {});
            root.current?.querySelector<HTMLElement>('[data-ui="lyrics-tap"]')?.focus();
          }}
        >
          {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </Button>
        {/* On press start, so the time is the key or button going down. */}
        <Button
          data-ui="lyrics-tap"
          variant="primary"
          autoFocus
          isDisabled={done}
          onPressStart={tap}
        >
          {t('lyrics.editor.tap')}
        </Button>
        <Button
          variant="primary"
          isDisabled={!done}
          onPress={() => {
            const lyrics = timedLyrics(lines.map((text, i) => ({ ms: times[i] ?? 0, text })));
            if (lyrics) runCommand('lyrics.save', { trackId: id, lyrics });
            close();
          }}
        >
          {t('lyrics.editor.save')}
        </Button>
      </div>
    </div>
  );
}
