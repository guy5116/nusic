import { useEffect, useState } from 'react';
import { Redirect, Route, Router, Switch, useLocation } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { onUiCommand, runCommand } from '../commands';
import { useUi } from '../stores/ui';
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
import { FolderTree } from '../views/FolderTree';
import { Gallery } from '../views/Gallery';
import { LibraryFolders } from '../views/LibraryFolders';
import { PlaylistPage } from '../views/Playlist';
import { Search } from '../views/Search';
import { Tools } from '../views/Tools';
import { Downloads } from '../views/Downloads';
import { ImportSheet } from './ImportSheet';
import { Notices } from './Notices';
import { NowPlayingBar } from './NowPlayingBar';
import { PlaylistNameDialog } from './PlaylistNameDialog';
import { RightPanel } from './RightPanel';
import { Sidebar } from './Sidebar';
import { Titlebar } from './Titlebar';
import styles from './App.module.css';

/** The search field in the sidebar. */
export const SEARCH_INPUT = '[data-ui="search-field"] input';

const isTextInput = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement);

export function App(): React.JSX.Element {
  const openImport = useUi((s) => s.openImport);
  const toggleQueue = useUi((s) => s.toggleQueue);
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
        openImport(args.url);
      }),
    [openImport],
  );
  useEffect(() => onUiCommand('view.toggleQueue', toggleQueue), [toggleQueue]);
  useEffect(
    () =>
      onUiCommand('nav.go', ({ view }) => {
        window.location.hash = `#/${view}`;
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
  // keybindings.md: Ctrl+F, or `/` outside text fields; Ctrl+Z outside text fields. The
  // remappable keymap arrives in 5.2.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      const ctrlF = ctrl && e.key === 'f';
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
      const undo = ctrl && e.key === 'z' && !isTextInput(e.target);
      if (undo) {
        e.preventDefault();
        runCommand('edit.undo', {}, 'keybinding');
        return;
      }
      if (!ctrlF && !(slash && !isTextInput(e.target))) return;
      e.preventDefault();
      runCommand('nav.search', {}, 'keybinding');
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <Router hook={useHashLocation}>
      <div className={styles.app} data-ui="app">
        <Sidebar />
        {titlebar === 'custom' ? <Titlebar /> : <div className={styles.top} />}
        <Content />
        <RightPanel />
        <NowPlayingBar />
        <ImportSheet />
        <PlaylistNameDialog />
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
  useEffect(() => {
    main?.scrollTo({ top: 0 });
  }, [main, location]);
  return (
    <main ref={setMain} className={styles.main} data-ui="content">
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
          <Route path="/diagnostics" component={Diagnostics} />
          <Route path="/tools" component={Tools} />
          <Route path="/downloads" component={Downloads} />
          <Route path="/about" component={About} />
          {__NUSIC_FLAVOR__ !== 'release' && <Route path="/gallery" component={Gallery} />}
          <Route>
            <Redirect to="/songs" replace />
          </Route>
        </Switch>
      </ScrollContext>
    </main>
  );
}
