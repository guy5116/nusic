// Rewind (phase-7 §7.6, ADR-514): a year of listening as story cards (hours listened, top
// artists, discoveries, late-night favorites), counted on this computer from local plays and any
// imported history. Save as images has the tasks window draw them as PNGs (ADR-515).
import { useEffect, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n';
import { hoursOf, type Rewind as Data, type RewindCard } from '../../shared/rewind';
import type { TopRow } from '../../shared/stats';
import { runCommand } from '../commands';
import { Button, Select } from '../ui/controls';
import styles from './Rewind.module.css';

function Card({
  id,
  kicker,
  children,
}: {
  id: RewindCard;
  kicker: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <li className={styles.slot}>
      <article
        className={styles.card}
        data-ui="rewind-card"
        data-card={id}
        aria-labelledby={`rewind-${id}`}
      >
        <h2 id={`rewind-${id}`} className={styles.kicker}>
          {kicker}
        </h2>
        {children}
      </article>
    </li>
  );
}

function Figure({ value, line }: { value: number; line: string }): React.JSX.Element {
  return (
    <p className={styles.figure}>
      <span className={styles.number}>{t('rewind.number', { count: value })}</span>
      <span className={styles.line}>{line}</span>
    </p>
  );
}

function Rows({ rows, from = 1 }: { rows: readonly TopRow[]; from?: number }): React.JSX.Element {
  if (rows.length === 0) return <p className={styles.none}>{t('rewind.none')}</p>;
  return (
    <ol className={styles.rows} start={from}>
      {rows.map((r) => (
        <li key={`${String(r.id)}${r.name}`} className={styles.row}>
          <span className={styles.name}>{r.name || t('stats.untitled')}</span>
          <span className={styles.sub}>{r.sub ?? t('stats.plays', { count: r.plays })}</span>
        </li>
      ))}
    </ol>
  );
}

export function Rewind(): React.JSX.Element {
  const [year, setYear] = useState<number | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void window.nusic.rewind.get(year === null ? {} : { year }).then((r) => {
      if (!live) return;
      setFailed(!r.ok);
      if (r.ok) setData(r.value);
    });
    return () => {
      live = false;
    };
  }, [year]);
  const hours = data ? hoursOf(data.listenedMs) : 0;
  const [top, ...rest] = data?.artists ?? [];
  const state = failed ? 'error' : !data ? 'loading' : data.plays === 0 ? 'empty' : 'ready';
  return (
    <div className={styles.view} data-ui="rewind" data-state={state}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.heading}>
            {data ? t('rewind.title', { year: data.year }) : t('nav.rewind')}
          </h1>
          <p className={styles.muted}>{t('rewind.local')}</p>
        </div>
        {data && (
          <div className={styles.actions}>
            {data.years.length > 1 && (
              <Select
                label={t('rewind.year')}
                ui="rewind-year"
                value={String(data.year)}
                options={data.years.map((y) => ({ value: String(y), label: String(y) }))}
                onChange={(v) => {
                  setYear(Number(v));
                }}
              />
            )}
            <Button
              variant="primary"
              data-ui="rewind-export"
              isDisabled={data.plays === 0}
              onPress={() => {
                runCommand('rewind.export', { year: data.year });
              }}
            >
              {t('rewind.export')}
            </Button>
          </div>
        )}
      </header>
      {failed && (
        <p className={styles.empty} data-ui="rewind-error" role="alert">
          {t('rewind.error')}
        </p>
      )}
      {data &&
        (data.plays === 0 ? (
          <p className={styles.empty} data-ui="rewind-empty">
            {t('rewind.empty', { year: data.year })}
          </p>
        ) : (
          // Scrolls sideways, story by story; focusable so the keys scroll it too.
          <ol
            className={styles.cards}
            aria-label={t('rewind.cards', { year: data.year })}
            data-ui="rewind-cards"
            tabIndex={0}
          >
            <Card id="hours" kicker={t('rewind.card.hours')}>
              <Figure value={hours} line={t('rewind.hoursLine', { count: hours })} />
              <p className={styles.note}>{t('rewind.playsLine', { count: data.plays })}</p>
              {data.imported > 0 && (
                <p className={styles.aside}>{t('stats.importedNote', { count: data.imported })}</p>
              )}
            </Card>
            <Card id="artists" kicker={t('rewind.card.artists')}>
              {top ? (
                <>
                  <p className={styles.hero}>
                    <span className={styles.heroName}>{top.name}</span>
                    <span className={styles.line}>{t('stats.plays', { count: top.plays })}</span>
                  </p>
                  {rest.length > 0 && <Rows rows={rest} from={2} />}
                </>
              ) : (
                <p className={styles.none}>{t('rewind.none')}</p>
              )}
            </Card>
            <Card id="discoveries" kicker={t('rewind.card.discoveries')}>
              <Figure
                value={data.newArtists}
                line={t('rewind.newArtists', { count: data.newArtists })}
              />
              <Rows rows={data.discoveries} />
            </Card>
            <Card id="night" kicker={t('rewind.card.night')}>
              <Figure
                value={data.latePlays}
                line={t('rewind.lateLine', { count: data.latePlays })}
              />
              <Rows rows={data.lateNight} />
            </Card>
          </ol>
        ))}
    </div>
  );
}
