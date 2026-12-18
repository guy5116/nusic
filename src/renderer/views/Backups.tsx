// Backups (phase-5 §5.7, ADR-370–374): settings, profiles (6.6's), themes, playlists and the full
// archive, each out to a file and back. Every file comes from main's native dialogs, and main
// says how it went in a notice; a full restore asks natively before it changes anything.
import { useState } from 'react';
import type { CommandArgs, CommandId } from '../../shared/commands';
import { t } from '../../shared/i18n';
import { Button } from '../ui/controls';
import styles from './Portability.module.css';

function Section({
  id,
  title,
  body,
  children,
}: {
  id: string;
  title: string;
  body: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className={styles.section} aria-labelledby={`backup-${id}`} data-ui={`backup-${id}`}>
      <h2 id={`backup-${id}`} className={styles.heading}>
        {title}
      </h2>
      <p className={styles.body}>{body}</p>
      <div className={styles.actions}>{children}</div>
    </section>
  );
}

export function Backups(): React.JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const run = <Id extends CommandId>(id: Id, args: CommandArgs<Id>): void => {
    setError(null);
    void window.nusic.commands.dispatch({ id, args, origin: 'menu' }).then((r) => {
      if (!r.ok) setError(t(r.error.messageKey));
    });
  };
  const button = <Id extends CommandId>(label: string, id: Id, args: CommandArgs<Id>) => (
    <Button
      onPress={() => {
        run(id, args);
      }}
    >
      {label}
    </Button>
  );
  return (
    <div className={styles.page} data-ui="backups">
      <h1 className={styles.title}>{t('backup.title')}</h1>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <Section id="settings" title={t('backup.settings')} body={t('backup.settingsBody')}>
        {button(t('backup.exportSettings'), 'backup.exportSettings', {})}
        {button(t('backup.importSettings'), 'backup.importSettings', {})}
        {button(t('backup.exportProfile'), 'profile.export', {})}
        {button(t('backup.importProfile'), 'profile.import', {})}
      </Section>
      <Section id="themes" title={t('backup.themes')} body={t('backup.themesBody')}>
        {button(t('backup.exportTheme'), 'theme.export', {})}
        {button(t('backup.importTheme'), 'theme.import', {})}
      </Section>
      <Section id="playlists" title={t('backup.playlists')} body={t('backup.playlistsBody')}>
        {button(t('backup.exportM3u8'), 'playlist.exportAll', { format: 'm3u8' })}
        {button(t('backup.exportJspf'), 'playlist.exportAll', { format: 'jspf' })}
        {button(t('backup.importPlaylist'), 'import.chooseFile', {})}
      </Section>
      <Section id="archive" title={t('backup.archive')} body={t('backup.archiveBody')}>
        {button(t('backup.exportArchive'), 'backup.exportArchive', {})}
        {button(t('backup.restoreArchive'), 'backup.restoreArchive', {})}
      </Section>
    </div>
  );
}
