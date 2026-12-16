import {
  ClockCounterClockwiseIcon,
  DotsThreeIcon,
  MicrophoneStageIcon,
  MusicNotesIcon,
  PlusIcon,
  VinylRecordIcon,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { APP_NAME } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { Button, MenuButton, MenuItem } from '../ui/controls';
import styles from './Sidebar.module.css';

const items: [path: string, key: string, icon: ReactNode][] = [
  ['/songs', 'nav.songs', <MusicNotesIcon key="i" />],
  ['/albums', 'nav.albums', <VinylRecordIcon key="i" />],
  ['/artists', 'nav.artists', <MicrophoneStageIcon key="i" />],
  ['/recent', 'nav.recent', <ClockCounterClockwiseIcon key="i" />],
];

export function Sidebar(): React.JSX.Element {
  const [location] = useLocation();
  const current = location === '/' ? '/songs' : location;
  return (
    <aside className={styles.sidebar} data-ui="sidebar">
      <div className={styles.head}>
        <span className={styles.wordmark}>{APP_NAME}</span>
        <MenuButton
          label={t('nav.menu')}
          icon={<DotsThreeIcon weight="bold" />}
          onAction={(key) => {
            if (key === 'import') runCommand('import.openSheet', {});
            if (key === 'folders') runCommand('nav.go', { view: 'folders' });
            if (key === 'diagnostics') runCommand('nav.go', { view: 'diagnostics' });
            if (key === 'about') runCommand('nav.go', { view: 'about' });
            if (key === 'quit') runCommand('app.quit', {});
          }}
        >
          <MenuItem id="import">{t('nav.import')}</MenuItem>
          <MenuItem id="folders">{t('nav.folders')}</MenuItem>
          <MenuItem id="diagnostics">{t('nav.diagnostics')}</MenuItem>
          <MenuItem id="about">{t('nav.about')}</MenuItem>
          <MenuItem id="quit">{t('nav.quit')}</MenuItem>
        </MenuButton>
      </div>
      <nav aria-label={t('nav.label')} className={styles.nav}>
        {items.map(([path, key, icon]) => (
          <Link
            key={path}
            href={path}
            className={styles.item}
            aria-current={current === path ? 'page' : undefined}
            data-ui="sidebar-item"
            data-state={current === path ? 'active' : 'idle'}
          >
            <span className={styles.icon}>{icon}</span>
            {t(key)}
          </Link>
        ))}
      </nav>
      <section className={styles.section} aria-labelledby="playlists-heading">
        <h2 id="playlists-heading" className={styles.sectionTitle}>
          {t('nav.playlists')}
        </h2>
        <p className={styles.hint}>{t('nav.noPlaylists')}</p>
      </section>
      <div className={styles.foot}>
        <Button
          onPress={() => {
            runCommand('import.openSheet', {});
          }}
        >
          <PlusIcon />
          {t('nav.import')}
        </Button>
      </div>
    </aside>
  );
}
