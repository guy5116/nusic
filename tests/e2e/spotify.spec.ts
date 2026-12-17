// Milestone 3.4 (phase-3 §3.4): Spotify import through the user's own Client ID. Sign-in goes
// through the system browser (stubbed: the test plays it) and the one-shot callback listener on
// 127.0.0.1; Spotify's answers come from tests/fixtures/spotify.ts through the net client's own
// session, so nothing reaches a real host.
import { expect, test } from '@playwright/test';
import {
  answerCallback,
  CLIENT_ID,
  FIRST_KEPT,
  installFakeSpotify,
  LISTS,
  openedUrl,
  USER,
} from '../fixtures/spotify';
import { launch, uiWindow } from './launch';

test('connects with a Client ID, picks playlists and imports them with ghost rows', async () => {
  const app = await launch();
  try {
    await installFakeSpotify(app);
    const ui = await uiWindow(app);
    await ui.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'spotify.connect', args: {}, origin: 'palette' }),
    );
    const card = ui.locator('[data-ui="spotify"]');
    await expect(card).toHaveAttribute('data-state', 'off');
    // Said up front: Premium, a handful of users, and the file route without it.
    await expect(card.locator('[data-ui="spotify-premium"]')).toContainText('Premium');
    await expect(card.locator('[data-ui="spotify-premium"]')).toContainText('Playlist1.json');
    await expect(card).toContainText('http://127.0.0.1:8000/callback');
    const field = card.locator('[data-ui="spotify-client-id"] input');
    await expect(field).toBeFocused();

    await field.fill('my-client-id');
    await card.getByRole('button', { name: 'Connect' }).click();
    await expect(card.getByRole('alert')).toContainText('isn’t a Client ID');

    await field.fill(CLIENT_ID);
    await card.getByRole('button', { name: 'Connect' }).click();
    await expect(card).toHaveAttribute('data-state', 'waiting');
    const authorize = await openedUrl(app);
    expect(authorize.origin + authorize.pathname).toBe('https://accounts.spotify.com/authorize');
    expect(authorize.searchParams.get('redirect_uri')).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/u,
    );
    expect(authorize.searchParams.get('scope')).toBe(
      'playlist-read-private playlist-read-collaborative',
    );

    // A forged callback is turned away and the sign-in goes on waiting.
    expect((await answerCallback(app, 'forged')).status).toBe(404);
    await expect(card).toHaveAttribute('data-state', 'waiting');
    const back = await answerCallback(app);
    expect(back.status).toBe(200);
    await expect(card).toHaveAttribute('data-state', 'connected');
    await expect(card).toContainText(`Connected as ${USER.name}`);

    const rows = card.locator('[data-ui="spotify-playlist"]');
    await expect(rows).toHaveCount(LISTS.length);
    const weekly = rows.filter({ hasText: 'Discover Weekly' });
    await expect(weekly).toHaveAttribute('data-state', 'unreadable');
    await expect(weekly).toContainText('Copy its songs');
    await expect(weekly.getByRole('checkbox')).toBeDisabled();
    await expect(card.locator('[data-ui="spotify-liked"]')).toHaveAttribute('data-state', 'off');

    await rows.filter({ hasText: 'Morning Run' }).getByText('Morning Run').click();
    await rows.filter({ hasText: 'Kitchen Radio' }).getByText('Kitchen Radio').click();
    await card.getByRole('button', { name: 'Read 2 playlists' }).click();

    const draft = ui.locator('[data-ui="import-draft"]');
    await expect(draft).toContainText('Spotify');
    await expect(draft).toContainText(USER.name);
    await expect(draft).toContainText(`${String(FIRST_KEPT)} songs`);
    await draft.getByRole('button', { name: 'Import 2 playlists' }).click();

    const sessions = ui.locator('[data-ui="import-session"]');
    await expect(sessions).toHaveCount(2);
    await expect(sessions.first()).toHaveAttribute('data-state', 'done');
    await expect(sessions.last()).toHaveAttribute('data-state', 'done');
    // Each session keeps the playlist's URI for linking (ADR-183). The library is empty, so every
    // song is a ghost row in its playlist, in Spotify's order.
    const got = await ui.evaluate(async () => {
      const r = await window.nusic.imports.list({});
      const sessions = r.ok ? r.value.sessions : [];
      return Promise.all(
        sessions.map(async (s) => {
          const p = s.playlistId ? await window.nusic.playlists.get({ id: s.playlistId }) : null;
          const ghosts = p?.ok ? (p.value.playlist?.ghosts ?? []) : [];
          return { source: s.source, total: s.total, missing: s.missing, ghosts };
        }),
      );
    });
    const [run, kitchen] = [LISTS[0], LISTS[2]];
    expect(got.map((s) => s.source).sort()).toEqual(
      [`spotify:playlist:${run?.id ?? ''}`, `spotify:playlist:${kitchen?.id ?? ''}`].sort(),
    );
    for (const s of got) expect(s.missing).toBe(s.total);
    const k = got.find((s) => s.source.endsWith(kitchen?.id ?? '?'));
    expect(k?.ghosts.map((g) => g?.title)).toEqual(kitchen?.songs.map((x) => x.title));
    expect(got.find((s) => s !== k)?.total).toBe(FIRST_KEPT);

    // Disconnecting forgets everything; the card asks for a Client ID again.
    await card.getByRole('button', { name: 'Disconnect' }).click();
    await expect(card).toHaveAttribute('data-state', 'off');
    await expect(card.locator('[data-ui="spotify-client-id"] input')).toBeVisible();
  } finally {
    await app.close();
  }
});
