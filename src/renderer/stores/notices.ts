import { create } from 'zustand';
import type { EventPayload } from '../../shared/ipc/contract';

type Notice = EventPayload<'app.notice'> & { id: number };

interface NoticeState {
  items: Notice[];
  dismiss: (id: number) => void;
}

let next = 1;
export const useNotices = create<NoticeState>()((set) => ({
  items: [],
  dismiss: (id) => {
    set((s) => ({ items: s.items.filter((n) => n.id !== id) }));
  },
}));

window.nusic.on('app.notice', (n) => {
  const id = next++;
  useNotices.setState((s) => ({ items: [...s.items, { ...n, id }] }));
  if (n.level === 'info') {
    setTimeout(() => {
      useNotices.getState().dismiss(id);
    }, 8000);
  }
});
