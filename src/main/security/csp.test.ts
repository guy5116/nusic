import { describe, expect, it } from 'vitest';
import { APP_ORIGIN } from '../../shared/constants';
import { cspFor, skinCsp, vizCsp } from './csp';

const tail = "object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const ui =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' nusic-media: data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-src nusic-viz:; media-src 'none'; form-action 'none'; " +
  tail;

describe('per-window CSP (security.md §2)', () => {
  // Pinned whole: the Milkdrop frame (ADR-477) must change no other page's policy.
  it.each([
    ['ui', ui],
    ['mini', ui],
    [
      'engine',
      `default-src 'none'; script-src 'self'; connect-src 'self' nusic-media:; media-src nusic-media: blob:; worker-src 'self' blob:; form-action 'none'; ${tail}`,
    ],
    [
      'tasks',
      `default-src 'none'; script-src 'self'; img-src nusic-media: data: blob:; font-src 'self'; connect-src 'self' nusic-media:; worker-src 'self' blob:; ${tail}`,
    ],
    ['asset', `default-src 'none'; script-src 'self'; connect-src 'self'; ${tail}`],
  ] as const)('%s is unchanged', (kind, policy) => {
    expect(cspFor(kind)).toBe(policy);
  });

  it("gives the Milkdrop frame 'unsafe-eval', no connections, and the UI as its only parent", () => {
    expect(vizCsp([APP_ORIGIN])).toBe(
      "default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors nusic-app://nusic",
    );
  });

  it("gives the classic-skin frame no 'unsafe-eval' or 'unsafe-inline', its own fetches only", () => {
    expect(skinCsp([APP_ORIGIN])).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors nusic-app://nusic",
    );
  });

  it("allows 'unsafe-eval' nowhere else, dev builds included", () => {
    for (const kind of ['ui', 'mini', 'engine', 'tasks', 'asset'] as const) {
      expect(cspFor(kind)).not.toContain('unsafe-eval');
      expect(cspFor(kind, { origin: 'http://localhost:5173', styleNonce: 'n' })).not.toContain(
        'unsafe-eval',
      );
    }
  });
});
