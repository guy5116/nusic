import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import './theme/tokens.css';
import './theme/global.css';
import './commands';
import './stores/notices';
import './stores/player';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
