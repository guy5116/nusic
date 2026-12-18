// The browse views (phase-1 §1.3): Songs, Recently added, Albums, Artists, Genres and their
// detail pages. Lists come from main as ID arrays; tables fetch rows for what is on screen.
import { PlayIcon } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { t } from '../../shared/i18n';
import { ALBUM_SORTS, type AlbumRow, type ColumnId } from '../../shared/library';
import type { ContextSource } from '../../shared/player';
import { ALBUM_ART_MAX, ALBUM_ART_MIN } from '../../shared/settings';
import { useLibraryData } from '../stores/library';
import { setSetting, useSetting } from '../stores/settings';
import { Art } from '../ui/Art';
import { Button, Slider } from '../ui/controls';
import { Skeleton } from '../ui/Skeleton';
import { collectionMenu, context, decodeName, encodeName, goTo, playList } from './actions';
import { EmptyLibrary } from './Library';
import { TileGrid, type Tile } from './TileGrid';
import { TrackTable } from './TrackTable';
import styles from './Browse.module.css';

const listIds = (source: Parameters<typeof window.nusic.library.list>[0]['source']) =>
  window.nusic.library.list({ source });

export function PlayButton({ ids, source }: { ids: readonly number[]; source: ContextSource }) {
  return (
    <Button
      variant="primary"
      isDisabled={ids.length === 0}
      onPress={() => {
        playList(source, ids, 0);
      }}
    >
      <PlayIcon weight="fill" />
      {t('menu.play')}
    </Button>
  );
}

/** A heading, a count and a track table, or the empty state. */
function TrackView({
  title,
  ids,
  source,
  sortable = false,
  ui,
  empty = <EmptyLibrary />,
  starts,
}: {
  title: string;
  ids: readonly number[] | undefined;
  source: ContextSource;
  sortable?: boolean;
  ui: string;
  empty?: ReactNode;
  starts?: readonly number[] | undefined;
}): React.JSX.Element {
  return (
    <div className={styles.view} data-ui={ui}>
      <header className={styles.head}>
        <h1 className={styles.heading}>{title}</h1>
        {ids !== undefined && ids.length > 0 && (
          <>
            <span className={styles.count}>{t('browse.songs', { count: ids.length })}</span>
            <PlayButton ids={ids} source={source} />
          </>
        )}
      </header>
      {ids === undefined ? (
        <Skeleton kind="rows" />
      ) : ids.length === 0 ? (
        empty
      ) : (
        <TrackTable
          ids={ids}
          label={title}
          source={source}
          sortable={sortable}
          {...(starts ? { starts } : {})}
        />
      )}
    </div>
  );
}

export function Songs(): React.JSX.Element {
  const { sort } = useSetting('layout.trackColumns');
  // Grouped under album headings when the sort keeps albums together (ADR-422).
  const groups = useSetting('layout.groupByAlbum') && ALBUM_SORTS.has(sort.by);
  const data = useLibraryData(`${sort.by}:${String(sort.desc)}:${String(groups)}`, () =>
    listIds({ kind: 'all', sort, ...(groups ? { groups } : {}) }),
  );
  return (
    <TrackView
      ui="songs-view"
      title={t('nav.songs')}
      ids={data?.ids}
      starts={data?.starts}
      source={{ kind: 'view', name: 'songs' }}
      sortable
    />
  );
}

export function Recent(): React.JSX.Element {
  const data = useLibraryData('recent', () =>
    listIds({ kind: 'all', sort: { by: 'added', desc: true } }),
  );
  return (
    <TrackView
      ui="recent-view"
      title={t('nav.recent')}
      ids={data?.ids}
      source={{ kind: 'view', name: 'recent' }}
    />
  );
}

export const albumTile = (a: AlbumRow): Tile => ({
  key: String(a.id),
  title: a.title,
  subtitle: [a.artist ?? t('player.unknownArtist'), a.year === null ? '' : String(a.year)]
    .filter(Boolean)
    .join(' · '),
  href: `/album/${String(a.id)}`,
  art: a.art,
});

export function albumMenu(albums: readonly AlbumRow[]) {
  return (tile: Tile) => {
    const a = albums.find((x) => String(x.id) === tile.key);
    if (!a) return [];
    const { artistId } = a;
    return [
      ...collectionMenu({ kind: 'album', id: a.id }, context('album', a.title)),
      'separator' as const,
      {
        id: 'artist',
        label: t('menu.goToArtist'),
        disabled: artistId === null,
        run: () => {
          if (artistId !== null) goTo(`artist/${String(artistId)}`);
        },
      },
    ];
  };
}

export function Albums(): React.JSX.Element {
  const saved = useSetting('layout.albumArtSize');
  const [live, setLive] = useState<number | null>(null);
  const size = live ?? saved;
  const data = useLibraryData('albums', () => window.nusic.library.albums({}));
  const albums = data?.albums;
  return (
    <div className={styles.view} data-ui="albums-view">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('nav.albums')}</h1>
        {albums !== undefined && albums.length > 0 && (
          <>
            <span className={styles.count}>{t('browse.albums', { count: albums.length })}</span>
            <div className={styles.sizer}>
              <Slider
                aria-label={t('set.albumArtSize.label')}
                minValue={ALBUM_ART_MIN}
                maxValue={ALBUM_ART_MAX}
                step={8}
                value={size}
                onChange={setLive}
                onChangeEnd={(v) => {
                  setSetting('layout.albumArtSize', v);
                  setLive(null);
                }}
              />
            </div>
          </>
        )}
      </header>
      {albums === undefined ? (
        <Skeleton kind="tiles" size={size} />
      ) : albums.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <TileGrid
          kind="album-tile"
          label={t('nav.albums')}
          tiles={albums.map(albumTile)}
          size={size}
          menu={albumMenu(albums)}
        />
      )}
    </div>
  );
}

export const minutes = (ms: number): string =>
  t('browse.minutes', { count: Math.max(1, Math.round(ms / 60_000)) });

export function AlbumPage({ id }: { id: number }): React.JSX.Element | null {
  const data = useLibraryData(`album:${String(id)}`, () => window.nusic.library.album({ id }));
  if (data === undefined) return <LoadingPage />;
  const album = data.album;
  if (album === null) return <Missing />;
  const source = context('album', album.title);
  const exclude: ColumnId[] = ['album'];
  return (
    <div className={styles.view} data-ui="album-view">
      <header className={styles.hero} data-ui="album-hero">
        <Art hash={album.art} size={256} className={styles.heroArt ?? ''} />
        <div className={styles.heroText}>
          <span className={styles.kicker}>{t('browse.album')}</span>
          <h1 className={styles.title}>{album.title}</h1>
          <p className={styles.meta}>
            {album.artistId === null ? (
              (album.artist ?? t('player.unknownArtist'))
            ) : (
              <Link href={`/artist/${String(album.artistId)}`}>{album.artist}</Link>
            )}
            {[
              album.year === null ? null : String(album.year),
              t('browse.songs', { count: album.trackIds.length }),
              minutes(album.durationMs),
              album.genres.join(', ') || null,
            ]
              .filter((x) => x !== null)
              .map((x) => ` · ${x}`)
              .join('')}
          </p>
          <div className={styles.actions}>
            <PlayButton ids={album.trackIds} source={source} />
          </div>
        </div>
      </header>
      <TrackTable ids={album.trackIds} label={album.title} source={source} exclude={exclude} />
    </div>
  );
}

/** The initial shown for an artist or genre, skipping a leading article like the sort does. */
export const monogram = (name: string): string =>
  (Array.from(name.trim().replace(/^(the|an|a)\s+(?=\S)/i, ''))[0] ?? '?').toLocaleUpperCase();

export function Artists(): React.JSX.Element {
  const size = useSetting('layout.albumArtSize');
  const data = useLibraryData('artists', () => window.nusic.library.artists({}));
  const artists = data?.artists;
  return (
    <div className={styles.view} data-ui="artists-view">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('nav.artists')}</h1>
        {artists !== undefined && artists.length > 0 && (
          <span className={styles.count}>{t('browse.artists', { count: artists.length })}</span>
        )}
      </header>
      {artists === undefined ? (
        <Skeleton kind="tiles" size={size} />
      ) : artists.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <TileGrid
          kind="artist-tile"
          label={t('nav.artists')}
          tiles={artists.map((a) => ({
            key: String(a.id),
            title: a.name,
            subtitle: '',
            href: `/artist/${String(a.id)}`,
            monogram: monogram(a.name),
          }))}
          size={size}
          menu={(tile) =>
            collectionMenu({ kind: 'artist', id: Number(tile.key) }, context('artist', tile.title))
          }
        />
      )}
    </div>
  );
}

export function ArtistPage({ id }: { id: number }): React.JSX.Element | null {
  const size = useSetting('layout.albumArtSize');
  const data = useLibraryData(`artist:${String(id)}`, () => window.nusic.library.artist({ id }));
  const all = useLibraryData(`artist-all:${String(id)}`, () => listIds({ kind: 'artist', id }));
  if (data === undefined) return <LoadingPage />;
  const artist = data.artist;
  if (artist === null) return <Missing />;
  const source = context('artist', artist.name);
  return (
    <div className={styles.view} data-ui="artist-view">
      <header className={styles.hero}>
        <div className={`${styles.monogram ?? ''} ${styles.heroArt ?? ''}`} aria-hidden>
          {monogram(artist.name)}
        </div>
        <div className={styles.heroText}>
          <span className={styles.kicker}>{t('browse.artist')}</span>
          <h1 className={styles.title}>{artist.name}</h1>
          <p className={styles.meta}>
            {t('browse.songs', { count: artist.trackCount })} ·{' '}
            {t('browse.albums', { count: artist.albums.length })}
          </p>
          <div className={styles.actions}>
            <PlayButton ids={all?.ids ?? []} source={source} />
          </div>
        </div>
      </header>
      {artist.top.length > 0 && (
        <section className={styles.section} aria-labelledby="top-tracks">
          <h2 id="top-tracks" className={styles.sectionTitle}>
            {t('browse.topTracks')}
          </h2>
          <TrackTable ids={artist.top} label={t('browse.topTracks')} source={source} />
        </section>
      )}
      {artist.albums.length > 0 && (
        <section className={styles.section} aria-labelledby="artist-albums">
          <h2 id="artist-albums" className={styles.sectionTitle}>
            {t('nav.albums')}
          </h2>
          <TileGrid
            kind="album-tile"
            label={t('nav.albums')}
            tiles={artist.albums.map(albumTile)}
            size={size}
            menu={albumMenu(artist.albums)}
          />
        </section>
      )}
    </div>
  );
}

export function Genres(): React.JSX.Element {
  const size = useSetting('layout.albumArtSize');
  const data = useLibraryData('genres', () => window.nusic.library.genres({}));
  const genres = data?.genres;
  return (
    <div className={styles.view} data-ui="genres-view">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('nav.genres')}</h1>
      </header>
      {genres === undefined ? (
        <Skeleton kind="tiles" size={size} />
      ) : genres.length === 0 ? (
        <p className={styles.hint}>{t('browse.noGenres')}</p>
      ) : (
        <TileGrid
          kind="genre-tile"
          label={t('nav.genres')}
          tiles={genres.map((g) => ({
            key: g.name,
            title: g.name,
            subtitle: t('browse.songs', { count: g.count }),
            href: `/genre/${encodeName(g.name)}`,
            monogram: monogram(g.name),
          }))}
          size={size}
          menu={(tile) =>
            collectionMenu({ kind: 'genre', name: tile.key }, context('genre', tile.key))
          }
        />
      )}
    </div>
  );
}

export function GenrePage({ code }: { code: string }): React.JSX.Element {
  const name = decodeName(code) ?? '';
  const data = useLibraryData(`genre:${name}`, () => listIds({ kind: 'genre', name }));
  return (
    <TrackView
      ui="genre-view"
      title={name}
      ids={data?.ids}
      source={context('genre', name)}
      empty={<p className={styles.hint}>{t('browse.missing')}</p>}
    />
  );
}

/** An album, artist or playlist page while it loads. */
export function LoadingPage(): React.JSX.Element {
  return (
    <div className={styles.view}>
      <Skeleton kind="page" />
    </div>
  );
}

/** An album, artist or genre that is no longer in the library. */
export function Missing(): React.JSX.Element {
  return (
    <div className={styles.view} data-ui="missing-view">
      <p className={styles.hint}>{t('browse.missing')}</p>
    </div>
  );
}
