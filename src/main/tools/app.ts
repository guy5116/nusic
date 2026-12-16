// The tool manager in the running app: its commands, the native consent dialog and the file
// picker for a chosen binary. Consent is a native dialog so no theme can hide or restyle it
// (security.md §7); it names the purpose, size, source and license before anything downloads.
import { dialog, type BrowserWindow } from 'electron';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import type { SettingId, SettingValue } from '../../shared/settings';
import { TOOL_NAMES, toolSourceKey } from '../../shared/tools';
import { onMainCommand } from '../commands/dispatcher';
import type { NetClient } from '../net/client';
import type { InstallName } from './layout';
import { ToolManager } from './manager';
import { approxSize } from './sources';

export interface ToolAppDeps {
  userData: string;
  http: NetClient;
  settings: {
    get<Id extends SettingId>(id: Id): SettingValue<Id>;
    set(id: SettingId, value: unknown): Promise<Result<unknown>>;
  };
  notify: (n: EventPayload<'app.notice'>) => void;
  changed: () => void;
  ui: () => BrowserWindow | undefined;
  workerFile: string;
  display: (path: string) => string;
}

export function createTools(deps: ToolAppDeps): ToolManager {
  const { settings } = deps;
  const target = { platform: process.platform, arch: process.arch };
  const options = () => ({
    channel: settings.get('tools.ytdlpChannel'),
    ffmpegBuild: settings.get('tools.ffmpegBuild'),
    autoUpdate: settings.get('tools.autoUpdate'),
    paths: settings.get('tools.paths'),
  });

  const confirm = async (install: InstallName): Promise<boolean> => {
    const o = { target, ...options() };
    const size = approxSize(install, o);
    const { largest } = await tools.status();
    const detail = [
      t(`tools.${install}.purpose`),
      t('tools.size', size),
      t('tools.consent.source', {
        source: t(toolSourceKey(install, o.channel, o.ffmpegBuild, true)),
      }),
      t('tools.consent.license', { license: t(`tools.${install}.license`) }),
      t('tools.verification'),
      ...(largest === install
        ? [t('tools.largest', { name: TOOL_NAMES[install], size: size.download })]
        : []),
    ].join('\n\n');
    const opts = {
      type: 'question' as const,
      message: t('tools.consent.title', { name: TOOL_NAMES[install] }),
      detail,
      buttons: [t('tools.consent.install'), t('dialog.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const ui = deps.ui();
    const r = ui ? await dialog.showMessageBox(ui, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  };

  const tools = new ToolManager({
    userData: deps.userData,
    http: deps.http,
    isOffline: () => settings.get('network.offline'),
    options,
    confirm,
    notify: deps.notify,
    changed: deps.changed,
    workerFile: deps.workerFile,
    display: deps.display,
  });

  onMainCommand('tools.install', ({ tool }) => tools.install(tool));
  onMainCommand('tools.update', ({ tool }) => tools.install(tool));
  onMainCommand('tools.reinstall', ({ tool }) => tools.install(tool));
  onMainCommand('tools.rollback', ({ tool }) => tools.rollback(tool));
  onMainCommand('tools.verify', ({ tool }) => tools.verify(tool));
  onMainCommand('tools.checkUpdates', () => tools.checkUpdates(true));
  onMainCommand('tools.choosePath', async ({ binary }) => {
    const ui = deps.ui();
    const opts = {
      title: t('tools.choose.title', { name: TOOL_NAMES[binary] }),
      properties: ['openFile' as const],
    };
    const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const picked = r.canceled ? undefined : r.filePaths[0];
    if (picked === undefined) return ok(undefined);
    const checked = await tools.checkChosen(binary, picked);
    if (!checked.ok) return checked;
    const saved = await settings.set('tools.paths', {
      ...settings.get('tools.paths'),
      [binary]: checked.value,
    });
    if (!saved.ok) return err('TOOL_REFUSED', 'error.tool.refused');
    await tools.refresh();
    return ok(undefined);
  });
  onMainCommand('tools.clearPath', async ({ binary }) => {
    const paths = Object.fromEntries(
      Object.entries(settings.get('tools.paths')).filter(([b]) => b !== binary),
    );
    await settings.set('tools.paths', paths);
    await tools.refresh();
  });
  return tools;
}
