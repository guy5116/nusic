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
  /** The import sheet; its links are in stores/imports.ts. */
  importOpen: boolean;
  openImport: () => void;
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
  importOpen: false,
  openImport: () => {
    set({ importOpen: true });
  },
  closeImport: () => {
    set({ importOpen: false });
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
