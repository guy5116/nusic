// Messages over the engine ↔ UI MessagePort (architecture.md §4, §7).
export const PORT_MESSAGE_TYPE = 'nusic:engine-port';

export type ToEngine = { type: 'viz.subscribe' } | { type: 'viz.unsubscribe' };

export type FromEngine = {
  type: 'viz';
  t: number;
  freq: Uint8Array;
  timeL: Uint8Array;
  timeR: Uint8Array;
};
