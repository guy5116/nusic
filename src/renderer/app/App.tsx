import { useEffect, useState } from 'react';
import { Redirect, Route, Router, Switch } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { onUiCommand } from '../commands';
import { useUi } from '../stores/ui';
import { About } from '../views/About';
import { Diagnostics } from '../views/Diagnostics';
import { Gallery } from '../views/Gallery';
import { Library } from '../views/Library';
import { LibraryFolders } from '../views/LibraryFolders';
import { ImportSheet } from './ImportSheet';
import { Notices } from './Notices';
import { NowPlayingBar } from './NowPlayingBar';
import { RightPanel } from './RightPanel';
import { Sidebar } from './Sidebar';
import { Titlebar } from './Titlebar';
import styles from './App.module.css';

const libraryViews = [
  ['/songs', 'nav.songs'],
  ['/albums', 'nav.albums'],
  ['/artists', 'nav.artists'],
  ['/recent', 'nav.recent'],
] as const;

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
  return (
    <Router hook={useHashLocation}>
      <div className={styles.app} data-ui="app">
        <Sidebar />
        {titlebar === 'custom' ? <Titlebar /> : <div className={styles.top} />}
        <main className={styles.main} data-ui="content">
          <Switch>
            {libraryViews.map(([path, key]) => (
              <Route key={path} path={path}>
                <Library titleKey={key} />
              </Route>
            ))}
            <Route path="/folders" component={LibraryFolders} />
            <Route path="/diagnostics" component={Diagnostics} />
            <Route path="/about" component={About} />
            <Route path="/gallery" component={Gallery} />
            <Route>
              <Redirect to="/songs" replace />
            </Route>
          </Switch>
        </main>
        <RightPanel />
        <NowPlayingBar />
        <ImportSheet />
        <Notices />
      </div>
    </Router>
  );
}
