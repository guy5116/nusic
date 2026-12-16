import { useState } from 'react';
import { canCancel, UPDATE_HELPS, type DownloadJob } from '../../shared/downloads';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { useDownload } from '../stores/downloads';
import { useUi } from '../stores/ui';
import { Button, Dialog, ProgressBar, TextField } from '../ui/controls';
import styles from './ImportSheet.module.css';

/**
 * Paste one link and download it (phase-2 §2.2). A link that arrived by deep link or the command
 * line is only shown here: nothing is contacted until the user chooses Download (security.md §4).
 * 2.5 replaces this with preview cards, playlists and options.
 */
export function ImportSheet(): React.JSX.Element {
  const { open, url } = useUi((s) => s.importSheet);
  const close = useUi((s) => s.closeImport);
  return (
    <Dialog isOpen={open} onClose={close} title={t('import.sheet.title')} ui="import-sheet">
      {/* Mounted on each opening, so a new link starts a fresh form. */}
      <ImportForm key={url ?? ''} initial={url ?? ''} close={close} />
    </Dialog>
  );
}

function ImportForm({ initial, close }: { initial: string; close: () => void }): React.JSX.Element {
  const job = useDownload((s) => s.job);
  const [link, setLink] = useState(initial);
  const [refused, setRefused] = useState<string | null>(null);

  const start = async (): Promise<void> => {
    setRefused(null);
    const r = await window.nusic.commands.dispatch({
      id: 'downloads.start',
      args: { url: link.trim() },
      origin: 'menu',
    });
    if (r.ok) return;
    // Main has opened Download tools or Library folders to fix this; get out of the way.
    if (r.error.code.startsWith('TOOL_') || r.error.code === 'NO_MANAGED_FOLDER') close();
    else setRefused(r.error.messageKey);
  };

  return (
    <>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <TextField
          label={t('import.sheet.source')}
          placeholder={t('import.sheet.placeholder')}
          value={link}
          onChange={setLink}
          autoFocus
          data-ui="import-url-field"
        />
        <Button variant="primary" type="submit" isDisabled={link.trim() === ''}>
          {t('import.sheet.download')}
        </Button>
      </form>
      {refused && (
        <p className={styles.error} role="alert" data-ui="import-refused">
          {t(refused)}
        </p>
      )}
      {job ? <JobView job={job} /> : <p className={styles.notice}>{t('import.sheet.notice')}</p>}
      <Button onPress={close}>{t('import.sheet.cancel')}</Button>
    </>
  );
}

function JobView({ job }: { job: DownloadJob }): React.JSX.Element {
  const update =
    job.source.startsWith('youtube') && job.error !== null && UPDATE_HELPS.has(job.error.code);
  return (
    <section className={styles.job} data-ui="download-job" data-state={job.stage}>
      <p className={styles.title}>{job.title ?? job.url}</p>
      {job.artist && <p className={styles.artist}>{job.artist}</p>}
      <p className={styles.stage} aria-live="polite">
        {t(`download.stage.${job.stage}`)}
      </p>
      {job.error && (
        <p className={styles.error} role="alert" data-ui="download-error">
          {t(job.error.messageKey)}
        </p>
      )}
      {canCancel(job.stage) && (
        <ProgressBar
          label={t('download.progress')}
          {...(job.progress === null ? {} : { value: job.progress * 100 })}
        />
      )}
      <div className={styles.actions}>
        {canCancel(job.stage) && (
          <Button
            onPress={() => {
              runCommand('downloads.cancel', { id: job.id });
            }}
          >
            {t('download.cancel')}
          </Button>
        )}
        {job.stage === 'done' && job.trackId !== null && (
          <Button
            variant="primary"
            onPress={() => {
              runCommand('playback.playTrack', { trackId: job.trackId ?? 0 });
            }}
          >
            {t('download.play')}
          </Button>
        )}
        {/* A YouTube failure a newer yt-dlp may fix offers the update (phase-2 §2.1). */}
        {update && (
          <Button
            onPress={() => {
              runCommand('tools.update', { tool: 'yt-dlp' });
            }}
          >
            {t('download.updateTool')}
          </Button>
        )}
      </div>
    </section>
  );
}
