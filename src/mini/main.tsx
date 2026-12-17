// The mini player's page (phase-5 §5.1): the UI's tokens, theme and player store, one view.
import '@fontsource-variable/instrument-sans';
import '../renderer/theme/tokens.css';
import '../renderer/theme/global.css';
import { desktopPaletteLoaded, userCssLoaded } from '../renderer/theme/engine';
import '../renderer/stores/player';
import { createRoot } from 'react-dom/client';
import { IconWeight } from '../renderer/ui/icons';
import { MINI_WINDOW_TITLE } from '../shared/constants';
import { settingsLoaded } from '../renderer/stores/settings';
import { themesLoaded } from '../renderer/stores/themes';
import { Mini } from './Mini';

// Compositor rules match the window title exactly; main also refuses page renames.
document.title = MINI_WINDOW_TITLE;

void Promise.all([settingsLoaded, themesLoaded, desktopPaletteLoaded, userCssLoaded]).then(() => {
  const root = document.getElementById('root');
  if (root)
    createRoot(root).render(
      <IconWeight>
        <Mini />
      </IconWeight>,
    );
});
