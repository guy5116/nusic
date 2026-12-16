import { useState } from 'react';
import { Link } from 'wouter';
import { t } from '../../shared/i18n';
import { useNewestJob } from '../stores/downloads';
import { setSetting, useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Button, Choice, Dialog, TextField } from '../ui/controls';
import { JobRow } from '../views/Downloads';
import styles from './ImportSheet.module.css';

/**
 * Paste one link and download it (phase-2 §2.2). A link that arrived by deep link or the command
 * line is only shown here: nothing is contacted until the user chooses Download (security.md §4).
 * The newest download shows here; the rest are in the Downloads view (2.3). 2.5 replaces this
 * with preview cards, playlists and options.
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

type Saved = 'mp3-v0' | 'mp3-v2' | 'mp3-320' | 'original';

/**
 * What downloads are saved as (phase-2 §2.4): the `downloads.format` and `downloads.mp3Quality`
 * settings. Each download keeps the choice it was started with; 2.5 makes it per import.
 */
function FormatChoice(): React.JSX.Element {
  const format = useSetting('downloads.format');
  const quality = useSetting('downloads.mp3Quality');
  return (
    <Choice<Saved>
      label={t('import.format.label')}
      ui="import-format"
      value={format === 'original' ? 'original' : `mp3-${quality}`}
      options={[
        { value: 'mp3-v0', label: t('import.format.v0') },
        { value: 'mp3-v2', label: t('import.format.v2') },
        { value: 'mp3-320', label: t('import.format.320') },
        { value: 'original', label: t('import.format.original') },
      ]}
      description={t('import.format.hint')}
      onChange={(v) => {
        if (v === 'original') {
          setSetting('downloads.format', 'original');
          return;
        }
        setSetting('downloads.format', 'mp3');
        setSetting('downloads.mp3Quality', v === 'mp3-v0' ? 'v0' : v === 'mp3-v2' ? 'v2' : '320');
      }}
    />
  );
}

function ImportForm({ initial, close }: { initial: string; close: () => void }): React.JSX.Element {
  const job = useNewestJob();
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
      <div className={styles.format}>
        <FormatChoice />
      </div>
      {refused && (
        <p className={styles.error} role="alert" data-ui="import-refused">
          {t(refused)}
        </p>
      )}
      {job ? (
        <section className={styles.job} data-ui="download-job" data-state={job.status}>
          <JobRow job={job} announce />
        </section>
      ) : (
        <p className={styles.notice}>{t('import.sheet.notice')}</p>
      )}
      <div className={styles.actions}>
        <Button onPress={close}>{t('import.sheet.cancel')}</Button>
        <Link href="/downloads" className={styles.all ?? ''} onClick={close}>
          {t('download.all')}
        </Link>
      </div>
    </>
  );
}
