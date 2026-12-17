// Phosphor's weight for every icon that doesn't set its own (appearance.iconWeight, phase-6 §6.5).
import { IconContext } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useSetting } from '../stores/settings';

export function IconWeight({ children }: { children: ReactNode }): React.JSX.Element {
  const weight = useSetting('appearance.iconWeight');
  return (
    <IconContext value={{ color: 'currentColor', size: '1em', weight, mirrored: false }}>
      {children}
    </IconContext>
  );
}
