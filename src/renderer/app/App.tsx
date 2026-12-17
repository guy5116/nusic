import { useEffect, useLayoutEffect, useState } from 'react';
import { Redirect, Route, Router, Switch, useLocation } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { onUiCommand } from '../commands';
import { installKeymap } from '../keymap';
import { useFind } from '../stores/find';
import { useOutput } from '../stores/output';
import { addLinks, linksIn } from '../stores/imports';
import { usePlayer } from '../stores/player';
import { useUi } from '../stores/ui';
import { useEditor } from '../theme/editor';
import { ContextMenuHost } from '../ui/ContextMenu';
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
import { Diagnostics } from '../views/Diagnostics';
import { FIND_INPUT, FindMusic } from '../views/FindMusic';
import { FolderTree } from '../views/FolderTree';
import { Imports } from '../views/Imports';
import { Review } from '../views/Review';
import { firstField, Scrobbling } from '../views/Scrobbling';
import { Doctor } from '../views/Doctor';
import { sourceCard } from '../views/Sources';
import { SPOTIFY_FIELD } from '../views/Spotify';
import { Gallery } from '../views/Gallery';
import { LibraryFolders } from '../views/LibraryFolders';
import { SyncView } from '../views/Portability';
import { PlaylistPage } from '../views/Playlist';
import { Search } from '../views/Search';
import { Settings } from '../views/Settings';
import { Shortcuts } from '../views/Shortcuts';
import { Sound } from '../views/Sound';
import { Stats } from '../views/Stats';
import { Tools } from '../views/Tools';
import { Downloads } from '../views/Downloads';
import { DesktopPaletteDialog } from './DesktopPalette';
import { ImportSheet } from './ImportSheet';
import { Notices } from './Notices';
import { NowPlayingBar } from './NowPlayingBar';
import { Palette } from './Palette';
import { PlaylistNameDialog } from './PlaylistNameDialog';
import { TagEditor } from './TagEditor';
import { ThemeEditor } from './ThemeEditor';
import { LyricsEditor } from './Lyrics';
import { RightPanel } from './RightPanel';
import { SafeModeBar } from './SafeMode';
import { SmartEditor } from './SmartEditor';
import { Sidebar } from './Sidebar';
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
  // The theme editor takes the right-panel slot while it is open (6.2).
  const editingTheme = useEditor((s) => s.open);
  // The title bar style takes effect at the next launch (the window frame is fixed at creation).
  const [titlebar, setTitlebar] = useState<unknown>('custom');
  useEffect(() => {
    void window.nusic.settings.getAll({}).then((r) => {
      if (r.ok) setTitlebar(r.value['window.titlebar']);
    });
  }, []);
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
    });
    const offLyrics = onUiCommand('view.toggleLyrics', () => {
      useUi.getState().togglePanel('lyrics');
    });
    // The tap-to-sync editor, for the song playing (phase-4 §4.7).
    const offEdit = onUiCommand('lyrics.edit', () => {
      const id = usePlayer.getState().queue.current;
      if (id !== null) useUi.getState().editLyrics(id);
    });
    return () => {
      offQueue();
      offLyrics();
      offEdit();
    };
  }, []);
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
      <div className={styles.app} data-ui="app">
        <Sidebar />
        {titlebar === 'custom' ? <Titlebar /> : <div className={styles.top} />}
        <Content />
        {editingTheme ? <ThemeEditor /> : <RightPanel />}
        <NowPlayingBar />
        <ImportSheet />
        <PlaylistNameDialog />
        <TagEditor />
        <LyricsEditor />
        <SmartEditor />
        <DesktopPaletteDialog />
        <Palette />
        <Notices />
        <ContextMenuHost />
      </div>
    </Router>
  );
}

/** The content sheet: views scroll here, and it scrolls back to the top on navigation. */
function Content(): React.JSX.Element {
  const [main, setMain] = useState<HTMLElement | null>(null);
  const [location] = useLocation();
  // A layout effect, so it runs before the new view's own effects: Settings then scrolls to the
  // setting the palette chose instead of being sent back to the top.
  useLayoutEffect(() => {
    main?.scrollTo({ top: 0 });
  }, [main, location]);
  return (
    <main ref={setMain} className={styles.main} data-ui="content">
      <SafeModeBar />
      <ScrollContext value={main}>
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
          <Route path="/scrobbling" component={Scrobbling} />
          {__NUSIC_FLAVOR__ !== 'release' && <Route path="/gallery" component={Gallery} />}
          <Route>
            <Redirect to="/songs" replace />
          </Route>
        </Switch>
      </ScrollContext>
    </main>
  );
}
