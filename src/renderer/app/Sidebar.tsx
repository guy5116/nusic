import {
  ChartBarIcon,
  ClockCounterClockwiseIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FolderSimpleIcon,
  GlobeSimpleIcon,
  MagnifyingGlassIcon,
  MicrophoneStageIcon,
  MusicNotesIcon,
  PlusIcon,
  TagIcon,
  VinylRecordIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Button as AriaButton, Input, SearchField } from 'react-aria-components';
import { Link, useLocation } from 'wouter';
import { APP_NAME } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { ART_STRENGTHS } from '../../shared/theme/art';
import { DEFAULT_THEME } from '../../shared/theme/theme';
import { runCommand } from '../commands';
import { useSetting } from '../stores/settings';
import { themeName, useThemes } from '../stores/themes';
import { useUi } from '../stores/ui';
import { useUserCss } from '../theme/engine';
import { Button, MenuButton, MenuItem, Submenu } from '../ui/controls';
import { SidebarPlaylists } from './SidebarPlaylists';
import styles from './Sidebar.module.css';

const items: [path: string, key: string, icon: ReactNode][] = [
  ['/songs', 'nav.songs', <MusicNotesIcon key="i" />],
  ['/albums', 'nav.albums', <VinylRecordIcon key="i" />],
  ['/artists', 'nav.artists', <MicrophoneStageIcon key="i" />],
  ['/genres', 'nav.genres', <TagIcon key="i" />],
  ['/folder-tree', 'nav.folderTree', <FolderSimpleIcon key="i" />],
  ['/recent', 'nav.recent', <ClockCounterClockwiseIcon key="i" />],
  ['/stats', 'nav.stats', <ChartBarIcon key="i" />],
  ['/find', 'nav.find', <GlobeSimpleIcon key="i" />],
  ['/downloads', 'nav.downloads', <DownloadSimpleIcon key="i" />],
];

/** Detail pages light up their list's entry. */
const parent: Record<string, string> = { album: '/albums', artist: '/artists', genre: '/genres' };

export function Sidebar(): React.JSX.Element {
  const [location] = useLocation();
  const section = /^\/([a-z]+)\//.exec(location)?.[1];
  const current =
    location === '/'
      ? '/songs'
      : ((section === undefined ? undefined : parent[section]) ?? location);
  const playlist = /^\/playlist\/(\d+)$/.exec(location)?.[1];
  const theme = useSetting('appearance.theme');
  const themes = useThemes((s) => s.all);
  // Album-art color is kept per theme (6.3); the submenu shows the theme showing's.
  const artColor = useSetting('appearance.artColor');
  const shownTheme = themes.has(theme) ? theme : DEFAULT_THEME;
  const customCss = useUserCss((s) => s.name);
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
            if (key === 'sync') runCommand('nav.go', { view: 'sync' });
            if (key === 'tools') runCommand('nav.go', { view: 'tools' });
            if (key === 'doctor') runCommand('nav.go', { view: 'doctor' });
            if (key === 'sound') runCommand('nav.go', { view: 'sound' });
            if (key === 'scrobbling') runCommand('nav.go', { view: 'scrobbling' });
            if (key === 'settings') runCommand('nav.go', { view: 'settings' });
            if (key === 'shortcuts') runCommand('nav.go', { view: 'shortcuts' });
            if (key === 'themeEditor') runCommand('theme.edit', {});
            if (key === 'desktopPalette') runCommand('theme.desktopPalette', {});
            if (key === 'customCss') runCommand('theme.chooseCustomCss', {});
            if (key === 'stopCustomCss') runCommand('theme.stopCustomCss', {});
            if (key === 'palette') runCommand('palette.open', {});
            if (key === 'diagnostics') runCommand('nav.go', { view: 'diagnostics' });
            if (key === 'about') runCommand('nav.go', { view: 'about' });
            if (key === 'quit') runCommand('app.quit', {});
          }}
        >
          <MenuItem id="import">{t('nav.import')}</MenuItem>
          <MenuItem id="folders">{t('nav.folders')}</MenuItem>
          <MenuItem id="sync">{t('nav.sync')}</MenuItem>
          <MenuItem id="tools">{t('nav.tools')}</MenuItem>
          <MenuItem id="doctor">{t('nav.doctor')}</MenuItem>
          <MenuItem id="sound">{t('nav.sound')}</MenuItem>
          <MenuItem id="scrobbling">{t('nav.scrobbling')}</MenuItem>
          <MenuItem id="settings">{t('nav.settings')}</MenuItem>
          <MenuItem id="shortcuts">{t('nav.shortcuts')}</MenuItem>
          <MenuItem id="palette">{t('cmd.palette.open')}</MenuItem>
          <MenuItem id="diagnostics">{t('nav.diagnostics')}</MenuItem>
          <MenuItem id="about">{t('nav.about')}</MenuItem>
          <Submenu label={t('nav.theme')} selected={theme}>
            {[...themes].map(([id, file]) => (
              <MenuItem
                key={id}
                id={id}
                onAction={() => {
                  runCommand('view.setTheme', { id });
                }}
              >
                {themeName(id, file)}
              </MenuItem>
            ))}
          </Submenu>
          <Submenu label={t('nav.artColor')} selected={artColor[shownTheme] ?? 'off'}>
            {ART_STRENGTHS.map((strength) => (
              <MenuItem
                key={strength}
                id={strength}
                onAction={() => {
                  runCommand('view.setArtColor', { strength });
                }}
              >
                {t(`nav.artColorValue.${strength}`)}
              </MenuItem>
            ))}
          </Submenu>
          <MenuItem id="desktopPalette">{t('nav.desktopPalette')}</MenuItem>
          <MenuItem id="customCss">{t('nav.customCss')}</MenuItem>
          {customCss !== null && (
            <MenuItem id="stopCustomCss">{t('nav.stopCustomCss', { name: customCss })}</MenuItem>
          )}
          <MenuItem id="themeEditor">{t('nav.themeEditor')}</MenuItem>
          <MenuItem id="quit">{t('nav.quit')}</MenuItem>
        </MenuButton>
      </div>
      <Search onSearchPage={location === '/search'} />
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
      <SidebarPlaylists current={playlist === undefined ? null : Number(playlist)} />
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

/** Typing searches at once and shows the Search view (phase-1 §1.3). */
function Search({ onSearchPage }: { onSearchPage: boolean }): React.JSX.Element {
  const query = useUi((s) => s.search);
  const setSearch = useUi((s) => s.setSearch);
  const [, navigate] = useLocation();
  return (
    <SearchField
      aria-label={t('search.title')}
      value={query}
      onChange={(v) => {
        setSearch(v);
        if (!onSearchPage && v.trim() !== '') navigate('/search');
      }}
      onSubmit={() => {
        if (!onSearchPage) navigate('/search');
      }}
      className={styles.search ?? ''}
      data-ui="search-field"
    >
      <MagnifyingGlassIcon className={styles.searchIcon} aria-hidden />
      <Input className={styles.searchInput ?? ''} placeholder={t('search.placeholder')} />
      <AriaButton className={styles.searchClear ?? ''} aria-label={t('search.clear')}>
        <XIcon />
      </AriaButton>
    </SearchField>
  );
}
