import { create } from 'zustand';
import { DEFAULT_PANEL, type PanelPlace } from '../../shared/layout';
import { EDIT_MAX } from '../../shared/tag-edit';

/** What the name dialog is for: a playlist, or a new profile (phase-6 §6.6). */
export type NameRequest =
  | { kind: 'create'; trackIds?: number[] }
  | { kind: 'rename'; id: number; name: string }
  | { kind: 'saveQueue' }
  | { kind: 'profile' };

interface UiState {
  nameDialog: NameRequest | null;
  askName: (r: NameRequest) => void;
  closeName: () => void;
  /** The import sheet; its links are in stores/imports.ts. */
  importOpen: boolean;
  openImport: () => void;
  closeImport: () => void;
  /** The right panel: Up Next or the lyrics (phase-4 §4.7), one at a time. */
  panel: 'queue' | 'lyrics' | null;
  togglePanel: (panel: 'queue' | 'lyrics') => void;
  /** Where the panel sits and its size: the view's remembered place, else the last (ADR-421). */
  place: Omit<PanelPlace, 'panel'>;
  /** Stage view (phase-7 §7.1) covers the window. */
  stage: boolean;
  setStage: (open: boolean) => void;
  /** The tap-to-sync editor's song. */
  lyricsEdit: number | null;
  editLyrics: (trackId: number | null) => void;
  /** The smart playlist rule editor (phase-4 §4.5): `id` null for a new one. */
  smartDialog: { id: number | null } | null;
  editSmart: (id?: number) => void;
  closeSmart: () => void;
  /** The tag editor's songs (phase-4 §4.6). */
  tagIds: number[] | null;
  editTags: (ids: number[]) => void;
  closeTags: () => void;
  /** The song whose provenance shows (phase-3 §3.6). */
  sourceId: number | null;
  showSource: (id: number | null) => void;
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
  panel: null,
  togglePanel: (panel) => {
    set((s) => ({ panel: s.panel === panel ? null : panel }));
  },
  place: {
    position: DEFAULT_PANEL.position,
    width: DEFAULT_PANEL.width,
    height: DEFAULT_PANEL.height,
  },
  stage: false,
  setStage: (stage) => {
    set({ stage });
  },
  lyricsEdit: null,
  editLyrics: (lyricsEdit) => {
    set({ lyricsEdit });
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
  sourceId: null,
  showSource: (sourceId) => {
    set({ sourceId });
  },
  search: '',
  setSearch: (search) => {
    set({ search });
  },
}));
