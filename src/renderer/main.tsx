import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import './theme/tokens.css';
import './theme/global.css';
import './commands';
import './stores/downloads';
import './stores/notices';
import './stores/player';
import { createRoot } from 'react-dom/client';
import { APP_NAME } from '../shared/constants';
import { App } from './app/App';

document.title = APP_NAME;

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
