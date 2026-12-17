import { create } from 'zustand';
import { EDIT_MAX } from '../../shared/tag-edit';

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
  /** The smart playlist rule editor (phase-4 §4.5): `id` null for a new one. */
  smartDialog: { id: number | null } | null;
  editSmart: (id?: number) => void;
  closeSmart: () => void;
  /** The tag editor's songs (phase-4 §4.6). */
  tagIds: number[] | null;
  editTags: (ids: number[]) => void;
  closeTags: () => void;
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
  smartDialog: null,
  editSmart: (id) => {
    set({ smartDialog: { id: id ?? null } });
  },
  closeSmart: () => {
    set({ smartDialog: null });
  },
  tagIds: null,
  editTags: (ids) => {
    if (ids.length > 0) set({ tagIds: ids.slice(0, EDIT_MAX) });
  },
  closeTags: () => {
    set({ tagIds: null });
  },
  search: '',
  setSearch: (search) => {
    set({ search });
  },
}));
