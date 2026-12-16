import { create } from 'zustand';

interface UiState {
  importSheet: { open: boolean; url: string | undefined };
  openImport: (url: string | undefined) => void;
  closeImport: () => void;
  queueOpen: boolean;
  toggleQueue: () => void;
  /** The Search view's query; the field is in the sidebar. */
  search: string;
  setSearch: (query: string) => void;
}

export const useUi = create<UiState>()((set) => ({
  importSheet: { open: false, url: undefined },
  openImport: (url) => {
    set({ importSheet: { open: true, url } });
  },
  closeImport: () => {
    set({ importSheet: { open: false, url: undefined } });
  },
  queueOpen: false,
  toggleQueue: () => {
    set((s) => ({ queueOpen: !s.queueOpen }));
  },
  search: '',
  setSearch: (search) => {
    set({ search });
  },
}));
