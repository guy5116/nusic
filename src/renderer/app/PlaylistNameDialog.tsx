// Asks for a playlist's name: to create one, rename one, or save Up Next as one (ADR-079). The
// dialog is UI state; what it does is a command.
import { useState, type SyntheticEvent } from 'react';
import { i18n, t } from '../../shared/i18n';
import { PLAYLIST_NAME_MAX, PlaylistNameSchema } from '../../shared/library';
import { runCommand } from '../commands';
import { useUi, type NameRequest } from '../stores/ui';
import { Button, Dialog, TextField } from '../ui/controls';
import styles from './PlaylistNameDialog.module.css';

const action = { create: 'createAction', rename: 'renameAction', saveQueue: 'saveAction' } as const;

export function PlaylistNameDialog(): React.JSX.Element {
  const req = useUi((s) => s.nameDialog);
  const close = useUi((s) => s.closeName);
  return (
    <Dialog
      isOpen={req !== null}
      onClose={close}
      title={req ? t(`playlist.dialog.${req.kind}`) : ''}
      ui="playlist-name-dialog"
    >
      {req && <NameForm req={req} close={close} />}
    </Dialog>
  );
}

function NameForm({ req, close }: { req: NameRequest; close: () => void }): React.JSX.Element {
  const [name, setName] = useState(() =>
    req.kind === 'rename'
      ? req.name
      : req.kind === 'saveQueue'
        ? t('playlist.upNextName', {
            date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(),
          })
        : '',
  );
  // A new playlist may stay unnamed: main names it "New playlist", "New playlist 2"…
  const blank = req.kind === 'create' && name.trim() === '';
  const valid = blank || PlaylistNameSchema.safeParse(name).success;
  const submit = (e: SyntheticEvent): void => {
    e.preventDefault();
    if (!valid) return;
    const named = blank ? {} : { name: name.trim() };
    if (req.kind === 'create')
      runCommand('playlist.create', {
        ...named,
        ...(req.trackIds ? { trackIds: req.trackIds } : {}),
      });
    else if (req.kind === 'rename')
      runCommand('playlist.rename', { id: req.id, name: name.trim() });
    else runCommand('queue.saveAsPlaylist', named);
    close();
  };
  return (
    <form className={styles.form} onSubmit={submit}>
      <TextField
        label={t('playlist.dialog.name')}
        value={name}
        onChange={setName}
        maxLength={PLAYLIST_NAME_MAX}
        autoFocus
        onFocus={(e) => {
          e.target.select();
        }}
        {...(req.kind === 'create' ? { placeholder: t('playlist.newName') } : {})}
      />
      <div className={styles.buttons}>
        <Button onPress={close}>{t('playlist.dialog.cancel')}</Button>
        <Button type="submit" variant="primary" isDisabled={!valid}>
          {t(`playlist.dialog.${action[req.kind]}`)}
        </Button>
      </div>
    </form>
  );
}
