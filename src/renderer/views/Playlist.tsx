// A playlist's page (phase-1 §1.6): the songs in the playlist's order, reordered by drag or
// Alt+↑/↓, removed with Delete, and added by dropping songs on it. Every edit is a command. A smart
// playlist (phase-4 §4.5) shows what its rules match now, in their order, and takes no edits.
import { DotsThreeIcon } from '@phosphor-icons/react';
import { useMemo, useRef } from 'react';
import { isTextDropItem, useDrop } from 'react-aria-components';
import { t } from '../../shared/i18n';
import { useLibraryData } from '../stores/library';
import { usePlaylists } from '../stores/playlists';
import { runCommand } from '../commands';
import { Art } from '../ui/Art';
import { Button } from '../ui/controls';
import { openContextMenu, pointIn } from '../ui/ContextMenu';
import { addToPlaylist, context, parseTrackIds, playlistMenu, TRACK_IDS_TYPE } from './actions';
import { LoadingPage, minutes, Missing, PlayButton } from './Browse';
import { LinkBar } from './LinkBar';
import { TrackTable, type TableEdit } from './TrackTable';
import styles from './Browse.module.css';

export function PlaylistPage({ id }: { id: number }): React.JSX.Element | null {
  const version = usePlaylists((s) => s.version);
  const data = useLibraryData(`playlist:${String(id)}:${String(version)}`, () =>
    window.nusic.playlists.get({ id }),
  );
  const p = data?.playlist;
  const ids = useMemo(() => p?.trackIds.map((track) => track ?? 0) ?? [], [p]);
  const edit = useMemo<TableEdit>(
    () => ({
      move: (itemIds, { key, position }) => {
        runCommand('playlist.move', { id, itemIds, target: { itemId: key, position } });
      },
      remove: (itemIds) => {
        runCommand('playlist.remove', { id, itemIds });
      },
      add: (trackIds, at) => {
        addToPlaylist(id, trackIds, at ? { itemId: at.key, position: at.position } : undefined);
      },
    }),
    [id],
  );
  if (p === undefined) return <LoadingPage />;
  if (p === null) return <Missing />;
  const source = context('playlist', p.name);
  const missing = ids.filter((track) => track === 0).length;
  const smart = p.kind === 'smart';
  return (
    <div className={styles.view} data-ui="playlist-view">
      <header className={styles.hero}>
        <Art hash={p.art} size={256} className={styles.heroArt ?? ''} />
        <div className={styles.heroText}>
          <span className={styles.kicker}>
            {t(
              smart
                ? 'playlist.smartKicker'
                : p.kind === 'linked'
                  ? 'playlist.linkedKicker'
                  : 'playlist.kicker',
            )}
          </span>
          <h1 className={styles.title}>{p.name}</h1>
          <p className={styles.meta}>
            {t('browse.songs', { count: p.count })}
            {p.durationMs > 0 && ` · ${minutes(p.durationMs)}`}
            {missing > 0 && ` · ${t('playlist.missing', { count: missing })}`}
          </p>
          <div className={styles.actions}>
            <PlayButton ids={ids.filter((track) => track > 0)} source={source} />
            <Button
              variant="icon"
              aria-label={t('playlist.menu')}
              onPress={(e) => {
                openContextMenu(pointIn(e.target), t('playlist.menu'), playlistMenu(p));
              }}
            >
              <DotsThreeIcon weight="bold" />
            </Button>
          </div>
        </div>
      </header>
      {!smart && <LinkBar id={id} />}
      {smart ? (
        ids.length === 0 ? (
          <p className={styles.dropZone} data-ui="playlist-empty">
            {t('playlist.smartEmpty')}
          </p>
        ) : (
          <TrackTable ids={ids} label={p.name} source={source} />
        )
      ) : ids.length === 0 ? (
        <EmptyDrop add={edit.add} />
      ) : (
        <TrackTable
          ids={ids}
          ghosts={p.ghosts}
          keys={p.itemIds}
          edit={edit}
          label={p.name}
          source={source}
        />
      )}
    </div>
  );
}

/** An empty playlist: a hint that is also a drop target. */
function EmptyDrop({ add }: { add: TableEdit['add'] }): React.JSX.Element {
  const ref = useRef<HTMLParagraphElement>(null);
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: (types) => (types.has(TRACK_IDS_TYPE) ? 'copy' : 'cancel'),
    onDrop: (e) => {
      const item = e.items.find(isTextDropItem);
      if (item?.types.has(TRACK_IDS_TYPE))
        void item.getText(TRACK_IDS_TYPE).then((text) => {
          add(parseTrackIds(text), null);
        });
    },
  });
  return (
    <p
      ref={ref}
      {...dropProps}
      className={styles.dropZone}
      data-ui="playlist-empty"
      data-drop-target={isDropTarget || undefined}
    >
      {t('playlist.empty')}
    </p>
  );
}
