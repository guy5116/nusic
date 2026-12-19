import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import './theme/tokens.css';
import './theme/global.css';
import { desktopPaletteLoaded, userCssLoaded } from './theme/engine';
import './commands';
import './stores/downloads';
import './stores/notices';
import './stores/player';
import { createRoot } from 'react-dom/client';
import { IconWeight } from './ui/icons';
import { APP_NAME } from '../shared/constants';
import { App } from './app/App';
import { settingsLoaded } from './stores/settings';
import { themesLoaded } from './stores/themes';
import { installVizDebug } from './viz/debug';
import { ErrorBoundary } from './ui/ErrorBoundary';

document.title = APP_NAME;
if (__NUSIC_FLAVOR__ !== 'release') installVizDebug();

// Render once the settings, themes and desktop palette, and so the theme, are in: the UI's first
// frame is themed. The empty window can still show Nightshift's background for a frame before
// that (ADR-385).
void Promise.all([settingsLoaded, themesLoaded, desktopPaletteLoaded, userCssLoaded]).then(() => {
  const root = document.getElementById('root');
  if (root)
    createRoot(root).render(
      <ErrorBoundary scope="app">
        <IconWeight>
          <App />
        </IconWeight>
      </ErrorBoundary>,
    );
});
