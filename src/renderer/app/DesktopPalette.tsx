// The desktop palette dialog (phase-6 §6.3, ADR-404): the palette file being synced, and which of
// its colors are the background, the text and the accent. Main's file dialog picks the file; the
// mapping is a setting. Swatches show what the app draws (`var(--token)`), after contrast fixes.
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import { PALETTE_ROLES, type PaletteRole } from '../../shared/theme/desktop';
import { onUiCommand, runCommand } from '../commands';
import { setSetting, useSetting } from '../stores/settings';
import { useDesktopPalette } from '../theme/engine';
import { Button, Dialog, Select } from '../ui/controls';
import styles from './DesktopPalette.module.css';

/** The token each role becomes, for its swatch. */
const TOKEN: Readonly<Record<PaletteRole, string>> = {
  background: '--surface-0',
  text: '--text-0',
  accent: '--accent',
};
/** The "not mapped" choice; no key path has a space. */
const NONE = ' ';

export function DesktopPaletteDialog(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  useEffect(
    () =>
      onUiCommand('theme.desktopPalette', () => {
        setOpen(true);
      }),
    [],
  );
  const close = (): void => {
    setOpen(false);
  };
  const { name, colors, problem } = useDesktopPalette();
  const map = useSetting('appearance.desktopPaletteMap');
  const keys = Object.keys(colors);
  return (
    <Dialog isOpen={open} onClose={close} title={t('desktopPalette.title')} ui="desktop-palette">
      <p className={styles.intro}>{t('desktopPalette.intro')}</p>
      <p
        className={styles.file}
        data-ui="desktop-palette-file"
        data-state={name === null ? 'off' : problem ? 'problem' : 'synced'}
      >
        {name === null ? t('desktopPalette.none') : t('desktopPalette.file', { name })}
      </p>
      {problem && (
        <p className={styles.problem} role="alert">
          {t(`desktopPalette.problem.${problem}`)}
        </p>
      )}
      {name !== null &&
        PALETTE_ROLES.map((role) => (
          <div key={role} className={styles.role} data-ui="desktop-palette-role" data-role={role}>
            <span
              className={styles.swatch}
              style={{ background: `var(${TOKEN[role]})` }}
              aria-hidden
            />
            <Select
              label={t(`desktopPalette.role.${role}`)}
              value={map[role] ?? NONE}
              options={[
                { value: NONE, label: t('desktopPalette.unmapped') },
                ...keys.map((k) => ({ value: k, label: k })),
              ]}
              onChange={(v) => {
                setSetting('appearance.desktopPaletteMap', {
                  ...map,
                  [role]: v === NONE ? null : v,
                });
              }}
            />
          </div>
        ))}
      <div className={styles.buttons}>
        {name !== null && (
          <Button
            onPress={() => {
              runCommand('theme.stopDesktopPalette', {});
            }}
          >
            {t('desktopPalette.stop')}
          </Button>
        )}
        <Button
          onPress={() => {
            runCommand('theme.chooseDesktopPalette', {});
          }}
        >
          {t(name === null ? 'desktopPalette.choose' : 'desktopPalette.change')}
        </Button>
        <Button variant="primary" onPress={close}>
          {t('desktopPalette.done')}
        </Button>
      </div>
    </Dialog>
  );
}
