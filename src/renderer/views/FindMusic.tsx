// Find music (phase-2 §2.6): a search box for people who don't have a link. Searching is a
// press of Search, never a keystroke (ADR-140). Each result is a card like the import sheet's:
// title, artists or channel, length, a square thumbnail, its kind and badges, a 15-second
// preview and Download, which hands it to the import sheet.
import { MusicNotesIcon, PlayIcon, StopIcon } from '@phosphor-icons/react';
import { QUERY_MAX, type Candidate } from '../../shared/find';
import { t } from '../../shared/i18n';
import { formatTime } from '../app/NowPlayingBar';
import { download, preview, search, useFind } from '../stores/find';
import { Button, TextField } from '../ui/controls';
import sheet from '../app/ImportSheet.module.css';
import styles from './Browse.module.css';

/** The search field, for `find.open`. */
export const FIND_INPUT = '[data-ui="find-field"] input';

export function FindMusic(): React.JSX.Element {
  const query = useFind((s) => s.query);
  const asked = useFind((s) => s.asked);
  const status = useFind((s) => s.status);
  const results = useFind((s) => s.results);
  const error = useFind((s) => s.error);
  return (
    <div className={styles.view} data-ui="find-view" data-state={status}>
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('find.title')}</h1>
      </header>
      <section className={styles.section}>
        <form
          role="search"
          className={sheet.form}
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <TextField
            label={t('find.field')}
            placeholder={t('find.placeholder')}
            value={query}
            onChange={(v) => {
              useFind.setState({ query: v });
            }}
            maxLength={QUERY_MAX}
            autoFocus
            data-ui="find-field"
          />
          <Button
            variant="primary"
            type="submit"
            isDisabled={query.trim() === '' || status === 'searching'}
          >
            {t('find.search')}
          </Button>
        </form>
        <p className={styles.hint}>{t('find.hint')}</p>
        <p className={styles.hint} role="status">
          {status === 'searching'
            ? t('find.searching')
            : status === 'done' && results.length === 0
              ? t('find.none', { query: asked ?? '' })
              : ''}
        </p>
      </section>
      {error && (
        <p className={sheet.error} role="alert" data-ui="find-error">
          {t(error)}
        </p>
      )}
      {results.length > 0 && (
        <ul
          className={sheet.cards}
          data-ui="find-results"
          aria-label={t('find.results', { query: asked ?? '' })}
        >
          {results.map((c) => (
            <Result key={c.id} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Result({ c }: { c: Candidate }): React.JSX.Element {
  const previewing = useFind((s) => (s.preview?.id === c.id ? s.preview : null));
  const meta = [c.artists.join(', '), c.durationS === null ? '' : formatTime(c.durationS)].filter(
    Boolean,
  );
  return (
    <li className={sheet.card} data-ui="find-card" data-state={c.kind}>
      <div className={sheet.thumb} aria-hidden>
        {c.thumb ? <img src={c.thumb} alt="" /> : <MusicNotesIcon />}
      </div>
      <div className={sheet.body}>
        <p className={sheet.title}>{c.title}</p>
        {meta.length > 0 && <p className={sheet.meta}>{meta.join(' · ')}</p>}
        <div className={sheet.badges}>
          <span className={sheet.badge} data-ui="find-badge" data-state={c.kind}>
            {t(`find.kind.${c.kind}`)}
          </span>
          {c.variant && (
            <span className={sheet.badge} data-ui="find-badge" data-state="variant">
              {t('find.variant')}
            </span>
          )}
          {c.inLibrary && (
            <span className={sheet.badge} data-ui="find-badge" data-state="in-library">
              {t('import.card.inLibrary')}
            </span>
          )}
        </div>
      </div>
      <div className={sheet.cardActions}>
        <Button
          variant="icon"
          aria-label={previewing ? t('find.stop') : t('find.preview', { title: c.title })}
          data-ui="find-preview"
          data-state={previewing ? (previewing.playing ? 'playing' : 'loading') : 'idle'}
          onPress={() => {
            preview(c.id);
          }}
        >
          {previewing ? <StopIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </Button>
        <Button
          data-ui="find-download"
          onPress={() => {
            download(c);
          }}
        >
          {t('find.download')}
        </Button>
      </div>
    </li>
  );
}
