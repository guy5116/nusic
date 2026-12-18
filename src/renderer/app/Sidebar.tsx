import {
  ChartBarIcon,
  ClockCounterClockwiseIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FolderSimpleIcon,
  GlobeSimpleIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  MicrophoneStageIcon,
  MusicNotesIcon,
  PlaylistIcon,
  PlusIcon,
  SidebarSimpleIcon,
  SparkleIcon,
  TagIcon,
  VinylRecordIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button as AriaButton, Input, SearchField } from 'react-aria-components';
import { Link, useLocation } from 'wouter';
import { APP_NAME } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { sidebarItems, type NavItem } from '../../shared/layout';
import { ART_STRENGTHS } from '../../shared/theme/art';
import { DEFAULT_THEME } from '../../shared/theme/theme';
import { runCommand } from '../commands';
import { useListActions } from '../lists';
import { usePlaylists } from '../stores/playlists';
import { useSetting } from '../stores/settings';
import { themeName, useThemes } from '../stores/themes';
import { useUi } from '../stores/ui';
import { useUserCss } from '../theme/engine';
import { Button, MenuButton, MenuItem, Submenu } from '../ui/controls';
import { openContextMenu, pointIn, type MenuEntry } from '../ui/ContextMenu';
import { playlistMenu } from '../views/actions';
import { SidebarPlaylists } from './SidebarPlaylists';
import styles from './Sidebar.module.css';

/** Each link's route and icon; which show, in which order, is layout.sidebarItems (6.5). */
const LINKS: Record<NavItem, [path: string, icon: ReactNode]> = {
  songs: ['/songs', <MusicNotesIcon key="i" />],
  albums: ['/albums', <VinylRecordIcon key="i" />],
  artists: ['/artists', <MicrophoneStageIcon key="i" />],
  genres: ['/genres', <TagIcon key="i" />],
  folderTree: ['/folder-tree', <FolderSimpleIcon key="i" />],
  recent: ['/recent', <ClockCounterClockwiseIcon key="i" />],
  stats: ['/stats', <ChartBarIcon key="i" />],
  find: ['/find', <GlobeSimpleIcon key="i" />],
  downloads: ['/downloads', <DownloadSimpleIcon key="i" />],
};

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
  const collapsed = useSetting('layout.sidebarCollapsed');
  return (
    <aside
      className={styles.sidebar}
      data-ui="sidebar"
      data-state={collapsed ? 'collapsed' : 'expanded'}
    >
      <div className={styles.head}>
        {!collapsed && <span className={styles.wordmark}>{APP_NAME}</span>}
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
            if (key === 'remote') runCommand('nav.go', { view: 'remote' });
            if (key === 'settings') runCommand('nav.go', { view: 'settings' });
            if (key === 'shortcuts') runCommand('nav.go', { view: 'shortcuts' });
            if (key === 'themeEditor') runCommand('theme.edit', {});
            if (key === 'desktopPalette') runCommand('theme.desktopPalette', {});
            if (key === 'customCss') runCommand('theme.chooseCustomCss', {});
            if (key === 'stopCustomCss') runCommand('theme.stopCustomCss', {});
            if (key === 'palette') runCommand('palette.open', {});
            if (key === 'backups') runCommand('nav.go', { view: 'backups' });
            if (key === 'privacy') runCommand('nav.go', { view: 'privacy' });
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
          <MenuItem id="remote">{t('nav.remote')}</MenuItem>
          <MenuItem id="settings">{t('nav.settings')}</MenuItem>
          <MenuItem id="shortcuts">{t('nav.shortcuts')}</MenuItem>
          <MenuItem id="palette">{t('cmd.palette.open')}</MenuItem>
          <MenuItem id="backups">{t('nav.backups')}</MenuItem>
          <MenuItem id="privacy">{t('nav.privacy')}</MenuItem>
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
      <Nav current={current} />
      <Pinned current={playlist === undefined ? null : Number(playlist)} />
      {!collapsed && (
        <SidebarPlaylists current={playlist === undefined ? null : Number(playlist)} />
      )}
      <div className={styles.foot}>
        <Button
          variant={collapsed ? 'icon' : 'quiet'}
          aria-label={t('nav.import')}
          onPress={() => {
            runCommand('import.openSheet', {});
          }}
        >
          <PlusIcon />
          {!collapsed && t('nav.import')}
        </Button>
        <Button
          variant="icon"
          aria-label={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          aria-expanded={!collapsed}
          data-ui="sidebar-collapse"
          onPress={() => {
            runCommand('view.toggleSidebar', {});
          }}
        >
          <SidebarSimpleIcon />
        </Button>
      </div>
    </aside>
  );
}

/**
 * The links, as layout.sidebarItems orders and hides them. Alt+↑/↓ moves the focused one; its
 * context menu hides or moves it (phase-6 §6.5).
 */
function Nav({ current }: { current: string }): React.JSX.Element {
  const saved = useSetting('layout.sidebarItems');
  const shown = sidebarItems(saved).filter((x) => !x.hidden);
  const nav = useRef<HTMLElement>(null);
  // The link that moved keeps focus after the list re-renders in its new order.
  const moved = useRef<NavItem | null>(null);
  useLayoutEffect(() => {
    if (moved.current === null) return;
    nav.current?.querySelector<HTMLElement>(`[data-item="${moved.current}"]`)?.focus();
    moved.current = null;
  });
  const focused = (): NavItem | undefined => {
    const id = (document.activeElement as HTMLElement | null)?.dataset.item;
    return shown.find((x) => x.id === id)?.id;
  };
  const move = (item: NavItem, by: -1 | 1): void => {
    moved.current = item;
    runCommand('view.moveSidebarItem', { item, by });
  };
  const focusAt = (i: number): void => {
    nav.current?.querySelectorAll<HTMLElement>('[data-item]')[i]?.focus();
  };
  useListActions(nav, {
    move: (to) => {
      const at = shown.findIndex((x) => x.id === focused());
      focusAt({ next: at + 1, previous: at - 1, first: 0, last: shown.length - 1 }[to]);
    },
    hasSelection: () => focused() !== undefined,
    shift: (by) => {
      const item = focused();
      if (item) move(item, by);
    },
  });
  const menu = (item: NavItem, i: number): MenuEntry[] => [
    {
      id: 'up',
      label: t('nav.moveUp'),
      disabled: i === 0,
      run: () => {
        move(item, -1);
      },
    },
    {
      id: 'down',
      label: t('nav.moveDown'),
      disabled: i === shown.length - 1,
      run: () => {
        move(item, 1);
      },
    },
    {
      id: 'hide',
      label: t('nav.hide'),
      run: () => {
        runCommand('view.toggleSidebarItem', { item });
      },
    },
    'separator',
    {
      id: 'customize',
      label: t('nav.customize'),
      run: () => {
        runCommand('nav.go', { view: 'settings/layout/sidebarItems' });
      },
    },
  ];
  return (
    <nav ref={nav} aria-label={t('nav.label')} className={styles.nav}>
      {shown.map(({ id }, i) => {
        const [path, icon] = LINKS[id];
        return (
          <Link
            key={id}
            href={path}
            className={styles.item}
            aria-current={current === path ? 'page' : undefined}
            title={t(`nav.${id}`)}
            data-ui="sidebar-item"
            data-state={current === path ? 'active' : 'idle'}
            data-item={id}
            onContextMenu={(e) => {
              e.preventDefault();
              openContextMenu({ x: e.clientX, y: e.clientY }, t(`nav.${id}`), menu(id, i));
            }}
            onKeyDown={(e) => {
              if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
              e.preventDefault();
              openContextMenu(pointIn(e.currentTarget), t(`nav.${id}`), menu(id, i));
            }}
          >
            <span className={styles.icon}>{icon}</span>
            <span className={styles.label}>{t(`nav.${id}`)}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Playlists pinned to the sidebar (phase-6 §6.5): under the links, also when it is collapsed. */
function Pinned({ current }: { current: number | null }): React.JSX.Element | null {
  const ids = useSetting('layout.pinnedPlaylists');
  const list = usePlaylists((s) => s.list);
  const pinned = ids.flatMap((id) => list.filter((p) => p.id === id));
  if (pinned.length === 0) return null;
  return (
    <nav aria-label={t('nav.pinned')} className={styles.nav} data-ui="sidebar-pinned">
      {pinned.map((p) => (
        <Link
          key={p.id}
          href={`/playlist/${String(p.id)}`}
          className={styles.item}
          aria-current={current === p.id ? 'page' : undefined}
          title={p.name}
          data-ui="sidebar-pin"
          data-state={current === p.id ? 'active' : 'idle'}
          onContextMenu={(e) => {
            e.preventDefault();
            openContextMenu({ x: e.clientX, y: e.clientY }, p.name, playlistMenu(p));
          }}
        >
          <span className={styles.icon}>
            {p.kind === 'smart' ? (
              <SparkleIcon />
            ) : p.kind === 'linked' ? (
              <LinkIcon />
            ) : (
              <PlaylistIcon />
            )}
          </span>
          <span className={styles.label}>{p.name}</span>
        </Link>
      ))}
    </nav>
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
