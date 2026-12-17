// Builds `window.nusic` from the IPC contract for one window kind. Never exposes ipcRenderer.
import { contextBridge, ipcRenderer } from 'electron';
import { channelsFor, EVENT_CHANNEL, PORT_CHANNEL, PORT_MESSAGE } from '../shared/ipc/contract';
import type { WindowKind } from '../shared/windows';

type Invoke = (input: unknown) => Promise<unknown>;

export function exposeApi(kind: WindowKind, opts: { enginePort: boolean }): void {
  const allowed = channelsFor(kind);
  const api: Record<
    string,
    Record<string, Invoke> | ((event: string, cb: (p: unknown) => void) => () => void)
  > = {};
  for (const channel of allowed.requests) {
    const [domain = '', method = ''] = channel.split('.');
    const group = (api[domain] ??= {}) as Record<string, Invoke>;
    group[method] = (input) => ipcRenderer.invoke(channel, input);
  }
  api.on = (event, cb) => {
    if (!(allowed.events as string[]).includes(event))
      throw new Error(`event not allowed: ${event}`);
    const listener = (_e: unknown, name: unknown, payload: unknown): void => {
      if (name === event) cb(payload);
    };
    ipcRenderer.on(EVENT_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(EVENT_CHANNEL, listener);
    };
  };
  contextBridge.exposeInMainWorld('nusic', api);

  // contextBridge cannot carry MessagePorts, so hand the engine port to the page by postMessage.
  if (opts.enginePort) {
    ipcRenderer.on(PORT_CHANNEL, (e, msg: unknown) => {
      const peer = (msg as { peer?: unknown } | null)?.peer;
      window.postMessage(
        { type: PORT_MESSAGE, peer: typeof peer === 'string' ? peer : '' },
        window.location.origin,
        e.ports,
      );
    });
  }
}
