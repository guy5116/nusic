import { useEffect, useLayoutEffect, useState } from 'react';
import { Redirect, Route, Router, Switch, useLocation } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { artUrl } from '../../shared/covers';
import { chromeShown } from '../../shared/windows';
import { onUiCommand } from '../commands';
import { installKeymap } from '../keymap';
import { useFind } from '../stores/find';
import { showNotice } from '../stores/notices';
import { useOutput } from '../stores/output';
import { addLinks, linksIn } from '../stores/imports';
import { useApp } from '../stores/app';
import { usePlayer } from '../stores/player';
import { setSetting, useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { useEditor } from '../theme/editor';
import { ContextMenuHost } from '../ui/ContextMenu';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { ScrollContext } from '../ui/scroll';
import { About } from '../views/About';
import {
  AlbumPage,
  Albums,
  ArtistPage,
  Artists,
  GenrePage,
  Genres,
  Recent,
  Songs,
} from '../views/Browse';
import { Backups } from '../views/Backups';
import { Diagnostics } from '../views/Diagnostics';
import { FIND_INPUT, FindMusic } from '../views/FindMusic';
import { FolderTree } from '../views/FolderTree';
import { Imports } from '../views/Imports';
import { Review } from '../views/Review';
import { firstField, Scrobbling } from '../views/Scrobbling';
import { Doctor } from '../views/Doctor';
import { sourceCard } from '../views/Sources';
import { HISTORY_SECTION } from '../views/History';
import { SPOTIFY_FIELD } from '../views/Spotify';
import { CrashView, Gallery } from '../views/Gallery';
import { LibraryFolders } from '../views/LibraryFolders';
import { SyncView } from '../views/Portability';
import { Privacy } from '../views/Privacy';
import { PlaylistPage } from '../views/Playlist';
import { Remote, RemoteBar, RemotePairingDialog } from '../views/Remote';
import { Search } from '../views/Search';
import { Settings } from '../views/Settings';
import { Shortcuts } from '../views/Shortcuts';
import { Sound } from '../views/Sound';
import { Rewind } from '../views/Rewind';
import { Stats } from '../views/Stats';
import { Tools } from '../views/Tools';
import { Downloads } from '../views/Downloads';
import { DesktopPaletteDialog } from './DesktopPalette';
import { ImportSheet } from './ImportSheet';
import { Notices } from './Notices';
import { rememberPanel, usePanelMemory } from './panels';
import { NowPlayingBar } from './NowPlayingBar';
import { Onboarding } from './Onboarding';
import { Palette } from './Palette';
import { PlaylistNameDialog } from './PlaylistNameDialog';
import { TagEditor } from './TagEditor';
import { ThemeEditor } from './ThemeEditor';
import { LyricsEditor } from './Lyrics';
import { RightPanel } from './RightPanel';
import { SafeModeBar } from './SafeMode';
import { SmartEditor } from './SmartEditor';
import { SourceDialog } from './SourceDialog';
import { Sidebar } from './Sidebar';
import { setStage, Stage } from './Stage';
import { Titlebar } from './Titlebar';
import styles from './App.module.css';

/** The search field in the sidebar. */
export const SEARCH_INPUT = '[data-ui="search-field"] input';

/** A drag of {{app}}'s own (tracks, playlists, jobs), which is never an import. */
const ownDrag = (types: readonly string[]): boolean =>
  types.some((x) => x.startsWith('application/x-nusic'));

/** Files or folders from outside (a file manager may add their URIs as text too). */
const draggedFiles = (types: readonly string[]): boolean =>
  !ownDrag(types) && types.includes('Files');

/** Links in a drag from outside: a URL list or plain text. */
const draggedText = (types: readonly string[]): boolean =>
  !ownDrag(types) && (types.includes('text/uri-list') || types.includes('text/plain'));

const dropsHere = (types: readonly string[]): boolean => draggedFiles(types) || draggedText(types);

export function App(): React.JSX.Element {
  const openImport = useUi((s) => s.openImport);
  const stage = useUi((s) => s.stage);
  // The theme editor takes the right-panel slot while it is open (6.2), docked right (ADR-421).
  const editingTheme = useEditor((s) => s.open);
  const panelPosition = useUi((s) => s.place.position);
  // The window's frame and backdrop are fixed when it is made; a change waits for a restart
  // (ADR-425), except the in-page backdrops, which switch at once.
  const made = useApp((s) => s.chrome);
  const titlebar = made?.titlebar ?? 'custom';
  const wanted = useSetting('window.backdrop');
  const backdrop = made ? chromeShown(made, made.titlebar, wanted).backdrop : 'solid';
  useEffect(() => {
    document.documentElement.dataset.backdrop = backdrop;
  }, [backdrop]);
  const collapsed = useSetting('layout.sidebarCollapsed');
  const barPosition = useSetting('layout.barPosition');
  const barPreset = useSetting('layout.barPreset');
  // Virtualized lists measure their rows once, so a new density mounts them afresh.
  const density = useSetting('layout.density');
  // First-run onboarding covers the rest until it is done or skipped (phase-7 §7.6).
  const onboarding = useSetting('onboarding.step') !== 'done';
  useEffect(
    () =>
      onUiCommand('onboarding.open', () => {
        setSetting('onboarding.step', 'welcome');
      }),
    [],
  );
  useEffect(
    () =>
      onUiCommand('import.openSheet', (args) => {
        // A link from a deep link or the command line waits to be looked up (security.md §4).
        if (args.url !== undefined) addLinks([args.url], 'outside');
        openImport();
      }),
    [openImport],
  );
  useEffect(() => {
    const offQueue = onUiCommand('view.toggleQueue', () => {
      useUi.getState().togglePanel('queue');
      rememberPanel();
    });
    const offLyrics = onUiCommand('view.toggleLyrics', () => {
      useUi.getState().togglePanel('lyrics');
      rememberPanel();
    });
    // Moving the panel shows it: Up Next when none is open (phase-6 §6.5).
    const offPlace = onUiCommand('view.setPanelPosition', ({ position }) => {
      useUi.setState((s) => ({ panel: s.panel ?? 'queue', place: { ...s.place, position } }));
      rememberPanel();
    });
    const offStage = onUiCommand('view.toggleStage', () => {
      setStage(!useUi.getState().stage);
    });
    const offCloseStage = onUiCommand('view.closeStage', () => {
      setStage(false);
    });
    // The tap-to-sync editor, for the song playing (phase-4 §4.7).
    const offEdit = onUiCommand('lyrics.edit', () => {
      const id = usePlayer.getState().queue.current;
      if (id !== null) useUi.getState().editLyrics(id);
    });
    // Where a song came from (phase-3 §3.6): the one asked about, else the one playing.
    const offSource = onUiCommand('track.showSource', ({ trackId }) => {
      const id = trackId ?? usePlayer.getState().queue.current;
      if (id !== null) useUi.getState().showSource(id);
    });
    // Its source link waits in the import sheet to be looked up (ADR-216).
    const offAgain = onUiCommand('track.downloadAgain', ({ trackId }) => {
      const id = trackId ?? usePlayer.getState().queue.current;
      if (id === null) return;
      void window.nusic.tracks.provenance({ id }).then((r) => {
        const url = r.ok ? r.value.sources.find((s) => s.url !== null)?.url : undefined;
        if (!url) {
          showNotice({ level: 'error', messageKey: 'error.linked.noSource' });
          return;
        }
        addLinks([url], 'typed');
        openImport();
      });
    });
    return () => {
      offQueue();
      offLyrics();
      offPlace();
      offStage();
      offCloseStage();
      offEdit();
      offSource();
      offAgain();
    };
  }, [openImport]);
  useEffect(
    () =>
      onUiCommand('playlist.newSmart', () => {
        useUi.getState().editSmart();
      }),
    [],
  );
  useEffect(
    () =>
      onUiCommand('nav.go', ({ view }) => {
        window.location.hash = `#/${view}`;
      }),
    [],
  );
  // The Scrobbling page, at the service's first field (phase-4 §4.9).
  useEffect(
    () =>
      onUiCommand('scrobble.connect', ({ service }) => {
        window.location.hash = '#/scrobbling';
        const focus = (tries: number): void => {
          const field = document.querySelector<HTMLInputElement>(firstField(service));
          if (field) field.focus();
          else if (tries > 0)
            requestAnimationFrame(() => {
              focus(tries - 1);
            });
        };
        focus(30);
      }),
    [],
  );
  // Import playlists, at the Spotify card's Client ID field or its picker (phase-3 §3.4).
  useEffect(
    () =>
      onUiCommand('spotify.connect', () => {
        window.location.hash = '#/imports';
        const focus = (tries: number): void => {
          const card = document.querySelector<HTMLElement>('[data-ui="spotify"]');
          const field = document.querySelector<HTMLInputElement>(SPOTIFY_FIELD);
          card?.scrollIntoView({ block: 'nearest' });
          if (field) field.focus();
          else if (!card && tries > 0)
            requestAnimationFrame(() => {
              focus(tries - 1);
            });
        };
        focus(30);
      }),
    [],
  );
  // The Stats page, at its imported listening history (phase-3 §3.7).
  useEffect(
    () =>
      onUiCommand('history.show', () => {
        window.location.hash = '#/stats';
        const focus = (tries: number): void => {
          const section = document.querySelector<HTMLElement>(HISTORY_SECTION);
          section?.scrollIntoView({ block: 'start' });
          if (section) section.querySelector<HTMLElement>('h2')?.focus();
          else if (tries > 0)
            requestAnimationFrame(() => {
              focus(tries - 1);
            });
        };
        focus(120); // the Stats page shows it once its numbers are in
      }),
    [],
  );
  // Import playlists, at another source's card: its first field or button (phase-3 §3.5).
  useEffect(
    () =>
      onUiCommand('import.fromSource', ({ source }) => {
        window.location.hash = '#/imports';
        const focus = (tries: number): void => {
          const card = document.querySelector<HTMLElement>(sourceCard(source));
          card?.scrollIntoView({ block: 'nearest' });
          if (card) card.querySelector<HTMLElement>('input, button')?.focus();
          else if (tries > 0)
            requestAnimationFrame(() => {
              focus(tries - 1);
            });
        };
        focus(30);
      }),
    [],
  );
  useEffect(
    () =>
      onUiCommand('nav.search', ({ query }) => {
        if (query !== undefined) useUi.getState().setSearch(query);
        window.location.hash = '#/search';
        document.querySelector<HTMLInputElement>(SEARCH_INPUT)?.focus();
      }),
    [],
  );
  useEffect(
    () =>
      onUiCommand('find.open', ({ query }) => {
        // A query fills the field; searching is still the user's press (ADR-140).
        if (query !== undefined) useFind.setState({ query });
        window.location.hash = '#/find';
        document.querySelector<HTMLInputElement>(FIND_INPUT)?.focus();
      }),
    [],
  );
  // Links or text dropped anywhere on the window open the import sheet, waiting (phase-2 §2.5).
  // Files and folders go to main, which asks before it adds or reads any (phase-5 §5.3, ADR-334).
  // Drops a view handles itself (React Aria's useDrop) are already default-prevented.
  useEffect(() => {
    const over = (e: DragEvent): void => {
      if (e.defaultPrevented || !e.dataTransfer || !dropsHere(e.dataTransfer.types)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const drop = (e: DragEvent): void => {
      if (e.defaultPrevented || !e.dataTransfer || !dropsHere(e.dataTransfer.types)) return;
      e.preventDefault();
      const d = e.dataTransfer;
      // Read now: the drag's data is gone once this handler returns.
      const links = linksIn(`${d.getData('text/uri-list')}\n${d.getData('text/plain')}`);
      const openLinks = (): void => {
        if (links.length === 0) return;
        addLinks(links, 'dropped');
        useUi.getState().openImport();
      };
      // A browser's image or link drag can carry a file with no path: then its link counts.
      if (draggedFiles(d.types))
        void window.nusic.dropFiles([...d.files]).then((r) => {
          if (r === null) openLinks();
        });
      else openLinks();
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  // The Sound view opens its file picker for an AutoEQ preset (ADR-242).
  useEffect(
    () =>
      onUiCommand('eq.chooseFile', () => {
        window.location.hash = '#/sound';
        useOutput.setState((s) => ({ pick: s.pick + 1 }));
      }),
    [],
  );
  // keybindings.md: the remappable keymap (Ctrl+F, `/`, Ctrl+Z and the rest; ADR-322).
  useEffect(installKeymap, []);
  return (
    <Router hook={useHashLocation}>
      <div
        key={density}
        className={styles.app}
        data-ui="app"
        data-titlebar={titlebar}
        data-sidebar={collapsed ? 'collapsed' : 'expanded'}
        data-bar-position={barPosition}
        data-bar-preset={barPreset}
        data-panel-position={editingTheme ? 'right' : panelPosition}
      >
        {backdrop === 'artBlur' && <Backdrop />}
        {/* Stage view covers the rest, which stays mounted (and scrolled) but out of reach. */}
        <div className={styles.contents} inert={stage || onboarding}>
          <Sidebar />
          {titlebar === 'custom' ? <Titlebar /> : <div className={styles.top} />}
          <Content />
          {editingTheme ? <ThemeEditor /> : <RightPanel />}
          <NowPlayingBar />
        </div>
        {stage && <Stage />}
        {onboarding && <Onboarding titlebar={titlebar === 'custom'} />}
        <ImportSheet />
        <PlaylistNameDialog />
        <TagEditor />
        <LyricsEditor />
        <SmartEditor />
        <SourceDialog />
        <DesktopPaletteDialog />
        <RemotePairingDialog />
        <Palette />
        <Notices />
        <ContextMenuHost />
      </div>
    </Router>
  );
}

/** The playing album's art, blurred behind the chrome; the base color when nothing plays. */
function Backdrop(): React.JSX.Element {
  const art = usePlayer((s) =>
    s.queue.current === null ? null : (s.tracks[s.queue.current]?.art ?? null),
  );
  return (
    <div
      className={styles.backdrop}
      data-ui="backdrop"
      data-state={art === null ? 'empty' : 'art'}
      style={art === null ? {} : { backgroundImage: `url("${artUrl(art, 256)}")` }}
      aria-hidden
    />
  );
}

/** The content sheet: views scroll here, and it scrolls back to the top on navigation. */
function Content(): React.JSX.Element {
  const [main, setMain] = useState<HTMLElement | null>(null);
  const [location] = useLocation();
  usePanelMemory();
  // A layout effect, so it runs before the new view's own effects: Settings then scrolls to the
  // setting the palette chose instead of being sent back to the top.
  useLayoutEffect(() => {
    main?.scrollTo({ top: 0 });
  }, [main, location]);
  return (
    <main ref={setMain} className={styles.main} data-ui="content">
      <SafeModeBar />
      <RemoteBar />
      <ScrollContext value={main}>
        {/* One view that fails to draw leaves the rest of the window (ADR-592). */}
        <ErrorBoundary scope="view" resetOn={location}>
          <Switch>
            <Route path="/songs" component={Songs} />
            <Route path="/albums" component={Albums} />
            <Route path="/album/:id">{({ id }) => <AlbumPage key={id} id={Number(id)} />}</Route>
            <Route path="/artists" component={Artists} />
            <Route path="/artist/:id">{({ id }) => <ArtistPage key={id} id={Number(id)} />}</Route>
            <Route path="/genres" component={Genres} />
            <Route path="/genre/:code">{({ code }) => <GenrePage key={code} code={code} />}</Route>
            <Route path="/playlist/:id">
              {({ id }) => <PlaylistPage key={id} id={Number(id)} />}
            </Route>
            <Route path="/folder-tree" component={FolderTree} />
            <Route path="/recent" component={Recent} />
            <Route path="/search" component={Search} />
            <Route path="/folders" component={LibraryFolders} />
            <Route path="/sync" component={SyncView} />
            <Route path="/diagnostics" component={Diagnostics} />
            <Route path="/privacy" component={Privacy} />
            <Route path="/backups" component={Backups} />
            <Route path="/tools" component={Tools} />
            <Route path="/downloads" component={Downloads} />
            <Route path="/find" component={FindMusic} />
            <Route path="/imports" component={Imports} />
            <Route path="/review">{() => <Review session={null} />}</Route>
            <Route path="/review/:session">
              {({ session }) => <Review key={session} session={session} />}
            </Route>
            <Route path="/doctor" component={Doctor} />
            <Route path="/about" component={About} />
            <Route path="/settings">
              <Settings />
            </Route>
            <Route path="/settings/*">
              {(params) => <Settings focus={params['*'].replaceAll('/', '.')} />}
            </Route>
            <Route path="/shortcuts" component={Shortcuts} />
            <Route path="/sound" component={Sound} />
            <Route path="/stats" component={Stats} />
            <Route path="/rewind" component={Rewind} />
            <Route path="/scrobbling" component={Scrobbling} />
            <Route path="/remote" component={Remote} />
            {__NUSIC_FLAVOR__ !== 'release' && <Route path="/gallery" component={Gallery} />}
            {__NUSIC_FLAVOR__ !== 'release' && (
              <Route path="/gallery/crash" component={CrashView} />
            )}
            <Route>
              <Redirect to="/songs" replace />
            </Route>
          </Switch>
        </ErrorBoundary>
      </ScrollContext>
    </main>
  );
}
