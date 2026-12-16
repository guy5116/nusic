import { create } from 'zustand';

/** What the playlist name dialog is for. */
export type NameRequest =
  | { kind: 'create'; trackIds?: number[] }
  | { kind: 'rename'; id: number; name: string }
  | { kind: 'saveQueue' };

interface UiState {
  nameDialog: NameRequest | null;
  askName: (r: NameRequest) => void;
  closeName: () => void;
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
  nameDialog: null,
  askName: (nameDialog) => {
    set({ nameDialog });
  },
  closeName: () => {
    set({ nameDialog: null });
  },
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
