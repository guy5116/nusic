// The profiles and the one in use (phase-6 §6.6), from main; checked again at the boundary.
import { create } from 'zustand';
import { DEFAULT_PROFILE, ProfilesViewSchema, type ProfilesView } from '../../shared/profile';

export const useProfiles = create<ProfilesView>()(() => ({
  active: DEFAULT_PROFILE,
  names: [DEFAULT_PROFILE],
}));

function set(payload: unknown): void {
  const parsed = ProfilesViewSchema.safeParse(payload);
  if (parsed.success) useProfiles.setState(parsed.data);
}

window.nusic.on('profiles.changed', set);
void window.nusic.profiles
  .get({})
  .then((r) => {
    if (r.ok) set(r.value);
  })
  .catch(() => undefined);
