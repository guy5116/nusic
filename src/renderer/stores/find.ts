// Find music (phase-2 §2.6): the typed query, the candidates main found for it, and the preview.
// A search runs only when asked (ADR-140); Download hands a result to the import sheet, which
// looks it up into its preview card with the import's options (§2.5).
import { create } from 'zustand';
import { watchUrl, type Candidate } from '../../shared/find';
import { addLinks, lookUp, sendsAway, useImports } from './imports';
import { usePlayer } from './player';
import { useUi } from './ui';

interface FindStore {
  /** The field. */
  query: string;
  /** The query the results answer, as sent. */
  asked: string | null;
  status: 'idle' | 'searching' | 'done' | 'failed';
  results: Candidate[];
  /** Why the search or a preview failed (an i18n key). */
  error: string | null;
  /** The result being previewed: its clip is being fetched, or plays. */
  preview: { id: string; playing: boolean } | null;
}

export const useFind = create<FindStore>()(() => ({
  query: '',
  asked: null,
  status: 'idle',
  results: [],
  error: null,
  preview: null,
}));

window.nusic.on('find.results', ({ query, candidates }) => {
  // A late answer (thumbnails) to an earlier search is not this one's.
  if (query !== useFind.getState().asked) return;
  useFind.setState({ status: 'done', results: candidates });
});

const dispatch = window.nusic.commands.dispatch;

/** Searches for what the field holds. Main answers with `find.results`, or a refusal here. */
export async function search(): Promise<void> {
  const query = useFind.getState().query.trim();
  if (query === '' || useFind.getState().status === 'searching') return;
  useFind.setState({ asked: query, status: 'searching', error: null });
  const r = await dispatch({ id: 'find.search', args: { query }, origin: 'menu' });
  if (r.ok || useFind.getState().asked !== query) return;
  useFind.setState({ status: 'failed', results: [], error: r.error.messageKey });
}

/** Plays a result's 15-second clip, or stops it if it is the one playing or being fetched. */
export function preview(id: string): void {
  if (useFind.getState().preview?.id === id) {
    stopPreview();
    return;
  }
  useFind.setState({ preview: { id, playing: false }, error: null });
  void dispatch({ id: 'find.preview', args: { id }, origin: 'menu' }).then((r) => {
    if (r.ok || useFind.getState().preview?.id !== id) return;
    // A newer preview or Stop canceled this one: nothing to say.
    useFind.setState({
      preview: null,
      error: r.error.code === 'CANCELED' ? null : r.error.messageKey,
    });
  });
}

export function stopPreview(): void {
  useFind.setState({ preview: null });
  void dispatch({ id: 'find.stopPreview', args: {}, origin: 'menu' });
}

// The preview deck says when a clip plays, stops or fails; the stop of the clip before the one
// being fetched is not this one's.
usePlayer.subscribe((s, before) => {
  const p = useFind.getState().preview;
  if (!p || s.preview === before.preview) return;
  if (s.preview.failed) useFind.setState({ preview: null, error: 'find.previewFailed' });
  else if (s.preview.playing) useFind.setState({ preview: { ...p, playing: true } });
  else if (p.playing) useFind.setState({ preview: null });
});

/**
 * Download goes through the import sheet (ADR-140): the result's link becomes a card, looked up
 * now (pressing Download is the confirmation), and the sheet's options and Download queue it.
 */
export function download(c: Candidate): void {
  const url = watchUrl(c.id);
  addLinks([url], 'typed');
  useUi.getState().openImport();
  // A card already looked up isn't looked up again: each costs a request.
  if (useImports.getState().cards.find((x) => x.link === url)?.state === 'ready') return;
  void lookUp(url).then((code) => {
    if (sendsAway(code)) useUi.getState().closeImport();
  });
}
