// A view that fails to render, or a library row holding numbers no UI writes, leaves the rest of
// the window working (ADR-592, ADR-593). Before, either blanked the window on every launch.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  app = await launch();
  ui = await uiWindow(app);
});

test.afterAll(async () => {
  await app.close();
});

const crash = (ui: Page) => ui.locator('[data-ui="crash"]');

test('a view that fails to render leaves the sidebar and the bar, and the next view shows', async () => {
  await ui.evaluate(() => {
    window.location.hash = '#/gallery/crash';
  });
  await expect(crash(ui)).toHaveAttribute('data-state', 'view');
  await expect(ui.locator('[data-ui="sidebar"]')).toBeVisible();
  await expect(ui.locator('[data-ui="now-playing"]')).toBeVisible();
  await ui.locator('[data-ui="sidebar"]').getByRole('link', { name: 'Albums' }).click();
  await expect(crash(ui)).toHaveCount(0);
  await expect(ui.locator('[data-ui="albums-view"]')).toBeVisible();
});

test('a restored library row rated 6 and added at an impossible time still draws', async () => {
  // What a hand-edited backup or portable library can hold: the database takes any integer.
  await app.evaluate(({ app: electronApp }) => {
    const mod = process.getBuiltinModule('node:module');
    const path = process.getBuiltinModule('node:path');
    const req = mod.createRequire(path.join(electronApp.getAppPath(), 'package.json'));
    type Db = { prepare(sql: string): { run(...a: unknown[]): void }; close(): void };
    const Database = req('better-sqlite3') as new (file: string) => Db;
    const db = new Database(path.join(electronApp.getPath('userData'), 'library.sqlite'));
    db.prepare(`INSERT INTO library_roots (id, path, mode) VALUES (1, '/e2e', 'watched')`).run();
    const track = db.prepare(
      `INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, rating, added_at)
       VALUES (?, 1, ?, 1, 1, ?, ?, ?, ?)`,
    );
    track.run(1, 'a.mp3', 'Too many stars', 'too many stars', 6, 9e15);
    track.run(2, 'b.mp3', 'Fewer than none', 'fewer than none', -1, -9e15);
    db.close();
  });
  await ui.reload();
  await ui.evaluate(() => {
    window.location.hash = '#/songs';
  });
  const rows = ui.locator('[data-ui="track-row"]');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Too many stars' })).toContainText('★★★★★');
  await expect(rows.filter({ hasText: 'Fewer than none' })).not.toContainText('★');
  await expect(crash(ui)).toHaveCount(0);
});
