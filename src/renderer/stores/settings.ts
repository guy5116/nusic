// The UI's view of the settings registry: loaded once, kept current by `settings.changed`.
import { create } from 'zustand';
import {
  defaultSettings,
  settingById,
  type SettingId,
  type SettingValue,
  type SettingValues,
} from '../../shared/settings';

export const useSettings = create<SettingValues>()(() => defaultSettings());

function apply(id: string, value: unknown): void {
  const parsed = settingById.get(id)?.schema.safeParse(value);
  if (parsed?.success) useSettings.setState({ [id]: parsed.data } as Partial<SettingValues>);
}

window.nusic.on('settings.changed', ({ id, value }) => {
  apply(id, value);
});
void window.nusic.settings.getAll({}).then((r) => {
  if (r.ok) for (const [id, value] of Object.entries(r.value)) apply(id, value);
});

export function useSetting<Id extends SettingId>(id: Id): SettingValue<Id> {
  return useSettings((s) => s[id]);
}

/** Shows the value at once and saves it; main validates and echoes it back. */
export function setSetting<Id extends SettingId>(id: Id, value: SettingValue<Id>): void {
  const before = useSettings.getState()[id];
  useSettings.setState({ [id]: value } as Partial<SettingValues>);
  void window.nusic.settings.set({ id, value }).then((r) => {
    if (!r.ok) apply(id, before);
  });
}
