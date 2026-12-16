import { DotsSixVerticalIcon, PlaylistIcon, XIcon } from '@phosphor-icons/react';
import { useState } from 'react';
import {
  DropIndicator,
  GridList,
  GridListItem,
  useDragAndDrop,
  type Selection,
} from 'react-aria-components';
import { t } from '../../shared/i18n';
import type { QueueSnapshot } from '../../shared/player';
import { runCommand } from '../commands';
import { usePlayer, useTrack } from '../stores/player';
import { useUi } from '../stores/ui';
import { Button } from '../ui/controls';
import styles from './RightPanel.module.css';

type Entry = QueueSnapshot['manual'][number];

/** React Aria props reject `undefined` class names. */
const css = (name: string): string => styles[name] ?? '';

/** The right-panel slot: Up Next (lyrics join it in 4.7). */
export function RightPanel(): React.JSX.Element | null {
  const open = useUi((s) => s.queueOpen);
  if (!open) return null;
  return (
    <aside
      className={styles.panel}
      data-ui="right-panel"
      data-state="queue"
      aria-labelledby="panel-title"
    >
      <UpNext />
    </aside>
  );
}

/** architecture.md §8: the playing track, then the manual queue, then the upcoming context. */
function UpNext(): React.JSX.Element {
  const { current, source, manual, manualTotal, upcoming, upcomingTotal } = usePlayer(
    (s) => s.queue,
  );
  const name = source?.kind === 'view' ? t(`nav.${source.name}`) : source?.name;
  const context = source ? t(`queue.context.${source.kind}`, { name }) : '';
  const empty = manualTotal + upcomingTotal === 0;
  return (
    <>
      <header className={styles.header}>
        <h2 id="panel-title" className={styles.title}>
          {t('queue.title')}
        </h2>
        <Button
          variant="quiet"
          isDisabled={empty}
          onPress={() => {
            runCommand('queue.clear', {});
          }}
        >
          {t('queue.clear')}
        </Button>
        {/* queue.saveAsPlaylist is registered; its handler arrives with playlists (ADR-043). */}
        <span title={t('queue.saveAsPlaylistLater')}>
          <Button variant="icon" aria-label={t('queue.saveAsPlaylistLater')} isDisabled>
            <PlaylistIcon />
          </Button>
        </span>
      </header>
      {source && (
        <p className={styles.context} data-ui="queue-context">
          {t('queue.playingFrom', { context })}
        </p>
      )}
      {current !== null && (
        <section className={styles.section} data-ui="queue-section" data-state="now">
          <h3 className={styles.heading}>{t('queue.nowPlaying')}</h3>
          <NowPlayingRow id={current} />
        </section>
      )}
      {manual.length > 0 && (
        <section className={styles.section} data-ui="queue-section" data-state="manual">
          <h3 className={styles.heading}>{t('queue.manual')}</h3>
          <QueueList
            label={t('queue.manual')}
            entries={manual}
            hidden={manualTotal - manual.length}
          />
        </section>
      )}
      {upcoming.length > 0 && (
        <section className={styles.section} data-ui="queue-section" data-state="context">
          <h3 className={styles.heading}>{t('queue.from', { context })}</h3>
          <QueueList
            label={t('queue.from', { context })}
            entries={upcoming}
            hidden={upcomingTotal - upcoming.length}
          />
        </section>
      )}
      {empty && <p className={styles.empty}>{t('empty.queue')}</p>}
    </>
  );
}

function NowPlayingRow({ id }: { id: number }): React.JSX.Element {
  const track = useTrack(id);
  return (
    <div className={styles.row} data-ui="queue-item" data-state="playing">
      <Meta title={track?.title} artist={track?.artist} />
    </div>
  );
}

function Meta({ title, artist }: { title?: string | undefined; artist?: string | undefined }) {
  return (
    <div className={styles.meta}>
      <span className={styles.rowTitle}>{title ?? t('player.unknownTrack')}</span>
      <span className={styles.rowArtist}>{artist || t('player.unknownArtist')}</span>
    </div>
  );
}

/** One reorderable section. Rows drag within their own section only. */
function QueueList({
  label,
  entries,
  hidden,
}: {
  label: string;
  entries: Entry[];
  hidden: number;
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(new Set());
  const { dragAndDropHooks } = useDragAndDrop<Entry>({
    getItems: (keys) => [...keys].map((k) => ({ 'text/plain': String(k) })),
    onReorder: (e) => {
      const position = e.target.dropPosition;
      if (position === 'on') return;
      runCommand('queue.move', {
        keys: [...e.keys].map(String),
        target: { key: String(e.target.key), position },
      });
    },
    renderDropIndicator: (target) => <DropIndicator target={target} className={css('drop')} />,
  });
  const removeSelected = (): void => {
    const keys = selected === 'all' ? entries.map((e) => e.key) : [...selected].map(String);
    if (keys.length > 0) runCommand('queue.remove', { keys: keys.slice(0, 1000) }, 'keybinding');
  };
  return (
    // keybindings.md: Delete removes the selection (capture: the grid stops key propagation).
    <div
      onKeyDownCapture={(e) => {
        if (e.key === 'Delete') removeSelected();
      }}
    >
      <GridList
        aria-label={label}
        items={entries}
        dragAndDropHooks={dragAndDropHooks}
        selectionMode="multiple"
        selectionBehavior="replace"
        selectedKeys={selected}
        onSelectionChange={setSelected}
        className={css('list')}
      >
        {(entry) => <QueueRow entry={entry} />}
      </GridList>
      {hidden > 0 && <p className={styles.more}>{t('queue.more', { count: hidden })}</p>}
    </div>
  );
}

function QueueRow({ entry }: { entry: Entry }): React.JSX.Element {
  const track = useTrack(entry.trackId);
  const title = track?.title ?? t('player.unknownTrack');
  return (
    <GridListItem id={entry.key} textValue={title} className={css('row')} data-ui="queue-item">
      <Button slot="drag" variant="icon" aria-label={t('queue.reorder', { title })}>
        <DotsSixVerticalIcon />
      </Button>
      <Meta title={track?.title} artist={track?.artist} />
      <Button
        variant="icon"
        aria-label={t('queue.remove', { title })}
        onPress={() => {
          runCommand('queue.remove', { keys: [entry.key] });
        }}
      >
        <XIcon />
      </Button>
    </GridListItem>
  );
}
