// Search (phase-1 §1.3): instant results grouped into artists, albums, songs and lyrics
// (phase-4 §4.7), with artist:/album:/year:/genre:/lyrics: filters. The query lives in the UI
// store; the field is in the sidebar.
import { t } from '../../shared/i18n';
import type { LyricsHit, SearchResult } from '../../shared/library';
import { ok } from '../../shared/result';
import { runCommand } from '../commands';
import { useTrack } from '../stores/player';
import { useLibraryData } from '../stores/library';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { collectionMenu, context } from './actions';
import { albumMenu, albumTile, monogram } from './Browse';
import { TileGrid } from './TileGrid';
import { TrackTable } from './TrackTable';
import styles from './Browse.module.css';

const NONE: SearchResult = { tracks: [], trackTotal: 0, albums: [], artists: [], lyrics: [] };
/** Filter syntax, the same in every language; the quoted example is translated. */
const FILTERS = ['artist:', 'album:', 'year:1990-1999', 'genre:', 'lyrics:'];

export function Search(): React.JSX.Element {
  const query = useUi((s) => s.search).trim();
  const size = useSetting('layout.albumArtSize');
  const result = useLibraryData(`search:${query}`, () =>
    query === '' ? Promise.resolve(ok(NONE)) : window.nusic.library.search({ query }),
  );
  const r = result ?? NONE;
  const empty =
    r.trackTotal === 0 && r.albums.length === 0 && r.artists.length === 0 && r.lyrics.length === 0;
  const source = context('search', query);
  return (
    <div className={styles.view} data-ui="search-view">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('search.title')}</h1>
      </header>
      {query === '' ? (
        <section className={styles.section}>
          <p className={styles.hint}>{t('search.hint')}</p>
          <ul className={styles.chips} aria-label={t('search.filters')}>
            {[...FILTERS, `"${t('search.exactWords')}"`].map((f) => (
              <li key={f} className={styles.chip}>
                {f}
              </li>
            ))}
          </ul>
        </section>
      ) : result !== undefined && empty ? (
        <p className={styles.hint} role="status">
          {t('search.none', { query })}
        </p>
      ) : (
        <>
          {r.artists.length > 0 && (
            <section className={styles.section} aria-labelledby="search-artists">
              <h2 id="search-artists" className={styles.sectionTitle}>
                {t('nav.artists')}
              </h2>
              <TileGrid
                kind="artist-tile"
                label={t('nav.artists')}
                size={Math.round(size * 0.75)}
                tiles={r.artists.map((a) => ({
                  key: String(a.id),
                  title: a.name,
                  subtitle: '',
                  href: `/artist/${String(a.id)}`,
                  monogram: monogram(a.name),
                }))}
                menu={(tile) =>
                  collectionMenu(
                    { kind: 'artist', id: Number(tile.key) },
                    context('artist', tile.title),
                  )
                }
              />
            </section>
          )}
          {r.albums.length > 0 && (
            <section className={styles.section} aria-labelledby="search-albums">
              <h2 id="search-albums" className={styles.sectionTitle}>
                {t('nav.albums')}
              </h2>
              <TileGrid
                kind="album-tile"
                label={t('nav.albums')}
                size={Math.round(size * 0.75)}
                tiles={r.albums.map(albumTile)}
                menu={albumMenu(r.albums)}
              />
            </section>
          )}
          {r.tracks.length > 0 && (
            <section className={styles.section} aria-labelledby="search-songs">
              <h2 id="search-songs" className={styles.sectionTitle}>
                {t('nav.songs')}
              </h2>
              {r.trackTotal > r.tracks.length && (
                <p className={styles.hint}>
                  {t('search.showing', { shown: r.tracks.length, total: r.trackTotal })}
                </p>
              )}
              <TrackTable ids={r.tracks} label={t('nav.songs')} source={source} />
            </section>
          )}
          {r.lyrics.length > 0 && (
            <section className={styles.section} aria-labelledby="search-lyrics">
              <h2 id="search-lyrics" className={styles.sectionTitle}>
                {t('search.lyrics')}
              </h2>
              <ul className={styles.hits} aria-labelledby="search-lyrics">
                {r.lyrics.map((hit) => (
                  <Hit key={hit.id} hit={hit} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** A song whose lyrics hold the words: its title and artist, and the words in context. */
function Hit({ hit }: { hit: LyricsHit }): React.JSX.Element {
  const track = useTrack(hit.id);
  return (
    <li data-ui="lyrics-hit">
      <button
        type="button"
        className={styles.hit}
        onClick={() => {
          runCommand('playback.playTrack', { trackId: hit.id });
        }}
      >
        <span className={styles.hitTitle}>
          {track?.artist
            ? t('search.lyricsHit', { title: track.title, artist: track.artist })
            : (track?.title ?? t('player.unknownTrack'))}
        </span>
        <span className={styles.hitLine}>{hit.line}</span>
      </button>
    </li>
  );
}
