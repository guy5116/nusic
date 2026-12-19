// The listening dashboard (phase-4 §4.9, ADR-306): plays, listening time, streaks, when you
// listen, and the top songs, artists and albums of a period. Main computes it from this library's
// own history; nothing here asks a service. Imported plays are counted and labelled.
import { DotsThreeIcon } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { t } from '../../shared/i18n';
import {
  STATS_PERIODS,
  type Stats as Data,
  type StatsPeriod,
  type TopRow,
} from '../../shared/stats';
import { runCommand } from '../commands';
import { openContextMenu, pointIn } from '../ui/ContextMenu';
import { Button, Choice } from '../ui/controls';
import { playList, trackMenu } from './actions';
import { History } from './History';
import styles from './Stats.module.css';

/** Rows a top list shows before "Show all". */
const SHORT = 10;
/** Monday first; `Date.getDay()` numbers, as the heatmap's rows are. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const HOUR_LABELS = new Set([0, 6, 12, 18]);

function weekday(day: number, style: 'short' | 'long'): string {
  // 2026-01-04 was a Sunday.
  return new Intl.DateTimeFormat(undefined, { weekday: style }).format(new Date(2026, 0, 4 + day));
}

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60);
  return h > 0
    ? t('stats.hoursMinutes', { h, m: minutes % 60 })
    : t('stats.minutes', { count: minutes });
}

/** 0 for none, else 1–4 by the share of the busiest hour. */
const level = (n: number, max: number): number => (n === 0 ? 0 : Math.ceil((n / max) * 4));

function Heatmap({ hours }: { hours: Data['hours'] }): React.JSX.Element {
  const max = Math.max(1, ...hours.flat());
  return (
    <table className={styles.heatmap} data-ui="stats-heatmap">
      <caption className={styles.srOnly}>{t('stats.heatmapCaption')}</caption>
      <thead>
        <tr>
          <td />
          {hours[0]?.map((_, h) => (
            <th key={h} scope="col" className={styles.hour}>
              <span className={HOUR_LABELS.has(h) ? undefined : styles.srOnly}>{h}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {WEEK.map((d) => (
          <tr key={d}>
            <th scope="row" className={styles.day}>
              <abbr title={weekday(d, 'long')}>{weekday(d, 'short')}</abbr>
            </th>
            {(hours[d] ?? []).map((n, h) => (
              <td
                key={h}
                className={styles.cell}
                data-level={level(n, max)}
                title={t('stats.cell', {
                  day: weekday(d, 'long'),
                  hour: String(h).padStart(2, '0'),
                  count: n,
                })}
              >
                <span className={styles.srOnly}>{n}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A song still in the library: the song menu, Remove from library and Delete file included. */
function songMenu(id: number, at: { x: number; y: number }): void {
  openContextMenu(
    at,
    t('table.trackMenu'),
    trackMenu([id], () => {
      playList({ kind: 'tracks', name: '' }, [id], 0);
    }),
  );
}

function Top({
  id,
  rows,
  link,
  menu,
}: {
  id: 'tracks' | 'artists' | 'albums';
  rows: TopRow[];
  /** The library page of a row that is still in the library. */
  link?: (id: number) => string;
  /** The menu of a row that is still in the library. */
  menu?: (id: number, at: { x: number; y: number }) => void;
}): React.JSX.Element {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHORT);
  return (
    <section className={styles.top} aria-labelledby={`stats-${id}`} data-ui={`stats-${id}`}>
      <h2 id={`stats-${id}`} className={styles.sectionTitle}>
        {t(`stats.top.${id}`)}
      </h2>
      {rows.length === 0 ? (
        <p className={styles.muted}>{t('stats.none')}</p>
      ) : (
        <ol className={styles.list}>
          {shown.map((r, i) => (
            <li
              key={`${String(r.id)}:${r.name}:${String(i)}`}
              className={`${styles.item} ${menu ? styles.withMenu : ''}`}
              onContextMenu={(e) => {
                if (!menu || r.id === null) return;
                e.preventDefault();
                menu(r.id, { x: e.clientX, y: e.clientY });
              }}
            >
              <span className={styles.rank}>{i + 1}</span>
              <span className={styles.names}>
                {link && r.id !== null ? (
                  <Link href={link(r.id)} className={styles.name}>
                    {r.name}
                  </Link>
                ) : (
                  <span className={styles.name}>{r.name || t('stats.untitled')}</span>
                )}
                {r.sub && <span className={styles.sub}>{r.sub}</span>}
              </span>
              <span className={styles.count}>
                {t('stats.plays', { count: r.plays })}
                {r.imported > 0 && (
                  <span className={styles.imported} data-ui="stats-imported">
                    {t('stats.importedCount', { count: r.imported })}
                  </span>
                )}
              </span>
              {menu &&
                (r.id === null ? (
                  <span />
                ) : (
                  <Button
                    variant="icon"
                    aria-label={t('stats.songMenu', { name: r.name })}
                    data-ui="stats-song-menu"
                    onPress={(e) => {
                      if (r.id !== null) menu(r.id, pointIn(e.target));
                    }}
                  >
                    <DotsThreeIcon weight="bold" />
                  </Button>
                ))}
            </li>
          ))}
        </ol>
      )}
      {rows.length > SHORT && (
        <Button
          onPress={() => {
            setAll(!all);
          }}
        >
          {all ? t('stats.showFewer') : t('stats.showAll', { count: rows.length })}
        </Button>
      )}
    </section>
  );
}

/** How long the library stays quiet before the page asks for its numbers again. */
const RELOAD_MS = 1000;

export function Stats(): React.JSX.Element {
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [data, setData] = useState<Data | null>(null);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void window.nusic.stats.get({ period }).then((r) => {
        if (live && r.ok) setData(r.value);
      });
    };
    load();
    // A play is written when it ends, and counts change with it. A scan sends a change per batch:
    // ask once they settle.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (): void => {
      clearTimeout(timer);
      timer = setTimeout(load, RELOAD_MS);
    };
    const off = window.nusic.on('library.changed', ({ kinds }) => {
      if (kinds.includes('tracks')) later();
    });
    // Imported history came, went or found its songs; not while an import is under way.
    const offHistory = window.nusic.on('history.changed', ({ busy }) => {
      if (busy === null) later();
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
      offHistory();
    };
  }, [period]);
  const tiles: [string, string][] = data
    ? [
        ['plays', t('stats.count', { count: data.plays })],
        ['time', duration(data.listenedMs)],
        ['current', t('stats.days', { count: data.streak.current })],
        ['longest', t('stats.days', { count: data.streak.longest })],
      ]
    : [];
  return (
    <div className={styles.view} data-ui="stats">
      <header className={styles.header}>
        <div>
          <h1 className={styles.heading}>{t('stats.title')}</h1>
          <p className={styles.muted}>{t('stats.local')}</p>
        </div>
        <div className={styles.actions}>
          <Button
            onPress={() => {
              runCommand('nav.go', { view: 'rewind' });
            }}
          >
            {t('stats.rewind')}
          </Button>
          <Button
            onPress={() => {
              runCommand('nav.go', { view: 'scrobbling' });
            }}
          >
            {t('stats.scrobbling')}
          </Button>
        </div>
      </header>
      <Choice
        label={t('stats.period')}
        ui="stats-period"
        value={period}
        options={STATS_PERIODS.map((p) => ({ value: p, label: t(`stats.periods.${p}`) }))}
        onChange={setPeriod}
      />
      {data && (
        <>
          <dl className={styles.tiles} data-ui="stats-summary">
            {tiles.map(([key, value]) => (
              <div key={key} className={styles.tile} data-ui={`stats-${key}`}>
                <dt className={styles.tileLabel}>{t(`stats.tile.${key}`)}</dt>
                <dd className={styles.tileValue}>{value}</dd>
              </div>
            ))}
          </dl>
          {data.imported > 0 && (
            <p className={styles.note} data-ui="stats-imported-note">
              {t('stats.importedNote', { count: data.imported })}
            </p>
          )}
          {data.plays === 0 ? (
            <p className={styles.empty}>
              {period === 'all' ? t('stats.emptyAll') : t('stats.emptyPeriod')}
            </p>
          ) : (
            <>
              <section aria-labelledby="stats-when" className={styles.when}>
                <h2 id="stats-when" className={styles.sectionTitle}>
                  {t('stats.when')}
                </h2>
                <Heatmap hours={data.hours} />
              </section>
              <div className={styles.tops}>
                <Top id="tracks" rows={data.tracks} menu={songMenu} />
                <Top id="artists" rows={data.artists} link={(id) => `/artist/${String(id)}`} />
                <Top id="albums" rows={data.albums} link={(id) => `/album/${String(id)}`} />
              </div>
            </>
          )}
        </>
      )}
      {/* After the stats, so history.show scrolls to where it stays. */}
      {data && <History />}
    </div>
  );
}
