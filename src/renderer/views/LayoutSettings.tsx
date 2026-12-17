// Settings with editors of their own (phase-6 §6.5): the sidebar's links, an installed font,
// and the note that a title bar or backdrop change waits for a restart.
import { ArrowDownIcon, ArrowUpIcon } from '@phosphor-icons/react';
import { useEffect, useId, useState } from 'react';
import { t } from '../../shared/i18n';
import { sidebarItems } from '../../shared/layout';
import { FontNameSchema } from '../../shared/theme/fonts';
import { chromeShown, effectiveBackdrop } from '../../shared/windows';
import { runCommand } from '../commands';
import { useApp } from '../stores/app';
import { useSetting } from '../stores/settings';
import { Button, Checkbox } from '../ui/controls';
import styles from './Settings.module.css';

/** Each link shown or hidden, moved up or down. */
export function SidebarItemsSetting(): React.JSX.Element {
  const items = sidebarItems(useSetting('layout.sidebarItems'));
  const label = useId();
  return (
    <>
      <p id={label} className={styles.label}>
        {t('set.sidebarItems.label')}
      </p>
      <ul className={styles.links} aria-labelledby={label}>
        {items.map(({ id, hidden }, i) => {
          const name = t(`nav.${id}`);
          return (
            <li key={id} className={styles.linkRow} data-ui="sidebar-link-setting" data-item={id}>
              <Checkbox
                isSelected={!hidden}
                onChange={() => {
                  runCommand('view.toggleSidebarItem', { item: id });
                }}
              >
                {name}
              </Checkbox>
              <Button
                variant="icon"
                aria-label={t('nav.moveUpNamed', { name })}
                isDisabled={i === 0}
                onPress={() => {
                  runCommand('view.moveSidebarItem', { item: id, by: -1 });
                }}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                variant="icon"
                aria-label={t('nav.moveDownNamed', { name })}
                isDisabled={i === items.length - 1}
                onPress={() => {
                  runCommand('view.moveSidebarItem', { item: id, by: 1 });
                }}
              >
                <ArrowDownIcon />
              </Button>
            </li>
          );
        })}
      </ul>
      <p className={styles.desc}>{t('set.sidebarItems.desc')}</p>
    </>
  );
}

let installed: Promise<string[]> | undefined;
/**
 * The installed families a font setting can take, once per session. queryLocalFonts() answers
 * through the UI's local-fonts check (ADR-011); without it, or on error, the list is empty and
 * the field takes typed names.
 */
function installedFamilies(): Promise<string[]> {
  installed ??= (window.queryLocalFonts?.() ?? Promise.resolve([]))
    .then((faces) =>
      [...new Set(faces.map((f) => f.family))]
        .filter((f) => FontNameSchema.safeParse(f).success)
        .sort((a, b) => a.localeCompare(b)),
    )
    .catch(() => []);
  return installed;
}

/** The families for a font field's suggestions; empty until they are in. */
export function useInstalledFamilies(): string[] {
  const [families, setFamilies] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void installedFamilies().then((f) => {
      if (live) setFamilies(f);
    });
    return () => {
      live = false;
    };
  }, []);
  return families;
}

/** A title bar or backdrop change shows once the window is made again: say so, offer it. */
export function RestartNotice({ id }: { id: 'window.titlebar' | 'window.backdrop' }) {
  const made = useApp((s) => s.chrome);
  const titlebar = useSetting('window.titlebar');
  const backdrop = useSetting('window.backdrop');
  if (!made) return null;
  const missing =
    id === 'window.backdrop' && effectiveBackdrop(backdrop, made.backdrops) !== backdrop;
  const restart =
    id === 'window.titlebar'
      ? titlebar !== made.titlebar
      : chromeShown(made, made.titlebar, backdrop).restart;
  if (!missing && !restart) return null;
  return (
    <div
      className={styles.notice}
      role="status"
      data-ui="restart-notice"
      data-state={restart ? 'restart' : 'missing'}
    >
      {missing && <p className={styles.desc}>{t('settings.backdropMissing')}</p>}
      {restart && (
        <>
          <p className={styles.desc}>{t('settings.restartNeeded')}</p>
          <Button
            onPress={() => {
              runCommand('app.restart', {});
            }}
          >
            {t('settings.restartNow')}
          </Button>
        </>
      )}
    </div>
  );
}
