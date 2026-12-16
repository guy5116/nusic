import { useEffect } from 'react';
import { Route, Router, Switch } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { TAGLINE, APP_NAME } from '../../shared/constants';
import { onUiCommand } from '../commands';
import { useUi } from '../stores/ui';
import { Diagnostics } from '../views/Diagnostics';
import { ImportSheet } from './ImportSheet';
import { Notices } from './Notices';
import { Titlebar } from './Titlebar';
import styles from './App.module.css';

export function App(): React.JSX.Element {
  const openImport = useUi((s) => s.openImport);
  useEffect(
    () =>
      onUiCommand('import.openSheet', (args) => {
        openImport(args.url);
      }),
    [openImport],
  );
  useEffect(
    () =>
      onUiCommand('nav.go', ({ view }) => {
        window.location.hash = `#/${view}`;
      }),
    [],
  );
  return (
    <div className={styles.app} data-ui="app">
      <Titlebar />
      <Router hook={useHashLocation}>
        <Switch>
          <Route path="/diagnostics" component={Diagnostics} />
          <Route>
            <main className={styles.main}>
              <h1 className={styles.wordmark}>{APP_NAME}</h1>
              <p className={styles.tagline}>{TAGLINE}</p>
            </main>
          </Route>
        </Switch>
      </Router>
      <ImportSheet />
      <Notices />
    </div>
  );
}
