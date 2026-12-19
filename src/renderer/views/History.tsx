// Imported listening history on the Stats page (phase-3 §3.7, ADR-450 to ADR-457): import Spotify's
// or ListenBrainz's export, or Last.fm's scrobbles, follow the import under way, and remove an
// import whole. Main reads, matches and saves; this only asks and shows.
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { HistoryState } from '../../shared/history';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import { formatDate } from '../ui/format';
import styles from './History.module.css';

/** The section `history.show` scrolls to. */
export const HISTORY_SECTION = '[data-ui="history"]';

const day = (ms: number): string =>
  formatDate(new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }), ms);

export function History(): React.JSX.Element | null {
  const [state, setState] = useState<HistoryState | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.history.list({}).then((r) => {
      if (live && r.ok) setState(r.value);
    });
    const off = window.nusic.on('history.changed', setState);
    return () => {
      live = false;
      off();
    };
  }, []);
  // Shown once listed, whole, so history.show scrolls to where it stays.
  if (!state) return null;
  const busy = state.busy;
  return (
    <section className={styles.history} data-ui="history" aria-labelledby="history-title">
      <h2 id="history-title" className={styles.title} tabIndex={-1}>
        {t('history.title')}
      </h2>
      <p className={styles.text}>{t('history.intro')}</p>
      <div className={styles.ways}>
        <div className={styles.way}>
          <p className={styles.hint}>{t('history.files.text')}</p>
          <Button
            isDisabled={busy !== null}
            data-ui="history-files"
            onPress={() => {
              runCommand('history.chooseFiles', {});
            }}
          >
            {t('history.files.choose')}
          </Button>
        </div>
        <div className={styles.way}>
          <p className={styles.hint}>{t('history.lastfm.sends')}</p>
          <Button
            isDisabled={busy !== null}
            data-ui="history-lastfm"
            onPress={() => {
              runCommand('history.lastfm', {});
            }}
          >
            {t('history.lastfm.read')}
          </Button>
        </div>
      </div>
      {busy && (
        <div className={styles.busy} data-ui="history-progress" data-state={busy.step}>
          <p className={styles.status} role="status">
            {busy.total === null
              ? t(`history.busy.${busy.step}`)
              : t(`history.busy.${busy.step}Of`, { done: busy.done, total: busy.total })}
          </p>
          {busy.step !== 'saving' && (
            <Button
              data-ui="history-cancel"
              onPress={() => {
                runCommand('history.cancel', {});
              }}
            >
              {t('history.cancel')}
            </Button>
          )}
        </div>
      )}
      {state.imports.length === 0 && <p className={styles.hint}>{t('history.none')}</p>}
      {state.imports.length > 0 && (
        <ul className={styles.list} data-ui="history-imports">
          {state.imports.map((h) => (
            <li key={h.id} className={styles.item} data-ui="history-import" data-state={h.source}>
              <span className={styles.names}>
                <span className={styles.name}>
                  {t(`history.source.${h.source}`)} · {h.name}
                </span>
                <span className={styles.sub}>
                  {t('history.plays', { count: h.plays, matched: h.matched })}
                  {h.from !== null &&
                    h.to !== null &&
                    ` · ${t('history.range', { from: day(h.from), to: day(h.to) })}`}
                  {` · ${t('history.importedOn', { date: day(h.createdAt) })}`}
                </span>
              </span>
              <Button
                aria-label={t('history.remove.label', { name: h.name })}
                data-ui="history-remove"
                onPress={() => {
                  runCommand('history.remove', { id: h.id });
                }}
              >
                {t('history.remove.button')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
