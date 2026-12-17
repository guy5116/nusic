import { exposeApi } from './expose';

// The mini player's own preload (architecture.md §1): only the channels its window kind allows.
exposeApi('mini', { enginePort: true });
