// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_NAME } from '../../shared/constants';
import { ErrorBoundary } from './ErrorBoundary';

let broken = true;
function View(): React.JSX.Element {
  if (broken) throw new RangeError('Invalid count value: -1');
  return <p>songs</p>;
}

function Window({ route }: { route: string }): React.JSX.Element {
  return (
    <ErrorBoundary scope="app">
      <nav>sidebar</nav>
      <ErrorBoundary scope="view" resetOn={route}>
        {route === 'songs' ? <View /> : <p>albums</p>}
      </ErrorBoundary>
      <footer>now playing</footer>
    </ErrorBoundary>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('error boundaries (ADR-592)', () => {
  it('keep the rest of the window when one view fails to render', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    broken = true;
    const { rerender } = render(<Window route="songs" />);
    expect(screen.getByText('sidebar')).toBeTruthy();
    expect(screen.getByText('now playing')).toBeTruthy();
    expect(screen.getByRole('alert').dataset.state).toBe('view');
    expect(screen.getByText('This view couldn’t be shown')).toBeTruthy();
    // Try again draws it again: still broken, still contained.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    // Going elsewhere shows the other view; fixed, the view comes back.
    rerender(<Window route="albums" />);
    expect(screen.getByText('albums')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    broken = false;
    rerender(<Window route="songs" />);
    expect(screen.getByText('songs')).toBeTruthy();
  });

  it('offer a reload when the window itself fails', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    broken = true;
    render(
      <ErrorBoundary scope="app">
        <nav>sidebar</nav>
        <View />
      </ErrorBoundary>,
    );
    expect(screen.queryByText('sidebar')).toBeNull();
    expect(screen.getByRole('alert').dataset.state).toBe('app');
    expect(screen.getByText(`${APP_NAME} ran into a problem`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(console.error).toHaveBeenCalledWith(
      '[ui] the app failed to render',
      expect.any(RangeError),
      expect.any(String),
    );
  });

  it('pass a healthy tree through untouched', () => {
    broken = false;
    render(<Window route="songs" />);
    expect(screen.getByText('songs')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
