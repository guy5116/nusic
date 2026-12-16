import { create } from 'zustand';

interface UiState {
  importSheet: { open: boolean; url: string | undefined };
  openImport: (url: string | undefined) => void;
  closeImport: () => void;
}

export const useUi = create<UiState>()((set) => ({
  importSheet: { open: false, url: undefined },
  openImport: (url) => {
    set({ importSheet: { open: true, url } });
  },
  closeImport: () => {
    set({ importSheet: { open: false, url: undefined } });
  },
}));
