// Builds `window.nusic` from the IPC contract for one window kind. Never exposes ipcRenderer.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  channelsFor,
  DROP_MAX,
  EVENT_CHANNEL,
  PORT_CHANNEL,
  PORT_MESSAGE,
} from '../shared/ipc/contract';
import type { WindowKind } from '../shared/windows';

type Invoke = (input: unknown) => Promise<unknown>;

export function exposeApi(kind: WindowKind, opts: { enginePort: boolean; drops?: boolean }): void {
  const allowed = channelsFor(kind);
  const api: Record<
    string,
    | Record<string, Invoke>
    | ((event: string, cb: (p: unknown) => void) => () => void)
    | ((files: File[]) => Promise<unknown>)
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
  // Dropped files go to main as paths from here, so the page never holds a path (ADR-334). Files
  // the page made itself have none.
  if (opts.drops) {
    api.dropFiles = (files: File[]) => {
      const paths = files.map((f) => webUtils.getPathForFile(f)).filter((p) => p !== '');
      return paths.length === 0
        ? Promise.resolve(null)
        : ipcRenderer.invoke('drop.files', { paths: paths.slice(0, DROP_MAX) });
    };
  }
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
