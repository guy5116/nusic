import { expect, it, vi } from 'vitest';
import { PORT_MESSAGE_TYPE, PreviewMessageSchema } from '../../shared/engine-protocol';
import type { DeckState } from '../../shared/player';

const listeners = new Map<string, (e: unknown) => void>();
const on = (type: string, f: (e: unknown) => void): void => {
  listeners.set(type, f);
};
const page = { hidden: false, addEventListener: on };
vi.stubGlobal('document', page);
vi.stubGlobal('window', {
  addEventListener: on,
  nusic: {
    on: () => () => undefined,
    player: { snapshot: () => new Promise(() => undefined) },
    library: { trackSummaries: () => new Promise(() => undefined) },
  },
});
const { onlyPositionMoved, usePlayer } = await import('./player');

const deck: DeckState = {
  trackId: 1,
  playing: true,
  position: 10,
  duration: 180,
  volume: 1,
  muted: false,
  approximate: false,
  speed: 1,
  loop: null,
};

it('tells a report that only moves the position from any other change', () => {
  expect(onlyPositionMoved(deck, { ...deck, position: 10.2 })).toBe(true);
  expect(onlyPositionMoved(deck, { ...deck, position: 10.2, playing: false })).toBe(false);
  expect(onlyPositionMoved(deck, { ...deck, loop: { a: 1, b: null } })).toBe(false);
  expect(
    onlyPositionMoved({ ...deck, loop: { a: 1, b: 2 } }, { ...deck, loop: { a: 1, b: 2 } }),
  ).toBe(true);
});

it('holds position-only reports while the page is hidden, and shows the latest when it shows', () => {
  const port = { onmessage: null as ((m: { data: unknown }) => void) | null, close: vi.fn() };
  listeners.get('message')?.({
    source: window,
    data: { type: PORT_MESSAGE_TYPE, peer: 'engine' },
    ports: [port],
  });
  const send = (state: DeckState): void => port.onmessage?.({ data: { type: 'state', state } });
  const position = (): number => usePlayer.getState().deck.position;

  // A deck report is parsed as one, never also as a preview message.
  const previewParse = vi.spyOn(PreviewMessageSchema, 'safeParse');
  send(deck);
  expect(position()).toBe(10);
  expect(previewParse).not.toHaveBeenCalled();
  page.hidden = true;
  send({ ...deck, position: 10.2 });
  send({ ...deck, position: 10.4 });
  expect(position()).toBe(10);
  // Anything else goes through at once, with its position.
  send({ ...deck, position: 10.6, volume: 0.5 });
  expect(usePlayer.getState().deck).toMatchObject({ position: 10.6, volume: 0.5 });
  send({ ...deck, position: 10.8, volume: 0.5 });
  expect(position()).toBe(10.6);
  page.hidden = false;
  listeners.get('visibilitychange')?.({});
  expect(position()).toBe(10.8);
  send({ ...deck, position: 11, volume: 0.5 });
  expect(position()).toBe(11);
  // A preview message is not a deck report.
  port.onmessage?.({ data: { type: 'preview', playing: true, failed: false } });
  expect(usePlayer.getState().preview).toEqual({ playing: true, failed: false });
  expect(previewParse).toHaveBeenCalledTimes(1);
  expect(position()).toBe(11);
});
