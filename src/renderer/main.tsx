import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import './theme/tokens.css';
import './theme/global.css';
import './theme/engine';
import './commands';
import './stores/downloads';
import './stores/notices';
import './stores/player';
import { createRoot } from 'react-dom/client';
import { APP_NAME } from '../shared/constants';
import { App } from './app/App';
import { settingsLoaded } from './stores/settings';

document.title = APP_NAME;

// The theme is applied before the first render, so a light theme never starts dark.
void settingsLoaded.then(() => {
  const root = document.getElementById('root');
  if (root) createRoot(root).render(<App />);
});
