# Keybindings

All bindings are remappable. Each binding is `{ key, command, args?, when }`.

## 1. `when` contexts

A binding fires only when its `when` expression is true. Expressions combine context keys with `&&`, `||` and `!`.

| Key | True when |
|---|---|
| `textInput` | Focus is in a text field, search box or editor |
| `listFocus` | A track list, grid or queue has focus |
| `hasSelection` | One or more items are selected |
| `stage` | The Stage view is open |
| `vim` | Vim mode is enabled |
| `modalOpen` | A dialog or sheet is open |
| `review` | The review queue is open (ADR-170) |
| `themeEditor` | Focus is in the theme editor (ADR-392) |
| `doctor` | The Library Doctor view is open (ADR-290) |

Defaults: single-letter and Space bindings require `!textInput && !modalOpen`. Arrow and Ctrl+arrow bindings require `!textInput`. The palette (Ctrl+K) works everywhere.

## 2. Defaults

| Action | Keys | When |
|---|---|---|
| Play / pause | Space | `!textInput && !modalOpen` |
| Seek −/+ 5 s (30 s with Shift) | ← / → | `!textInput && !listFocus` |
| Previous / next track | Ctrl+← / Ctrl+→ | `!textInput` |
| Volume down / up | Ctrl+↓ / Ctrl+↑ | `!textInput` |
| Mute | M | `!textInput && !modalOpen` |
| Command palette | Ctrl+K | always |
| Search | Ctrl+F, or `/` | `/` needs `!textInput` |
| Import | Ctrl+I | always |
| Find music | Ctrl+Shift+F | always |
| Play next (selection) | Shift+Q | `listFocus && hasSelection` |
| Add to queue (selection) | Q | `listFocus && hasSelection` |
| Love current track | Ctrl+L | always |
| Toggle queue panel | Ctrl+Shift+Q | always |
| Toggle lyrics panel | Ctrl+Shift+L | always |
| Shuffle | S | `!textInput && !modalOpen && !review` |
| Cycle repeat | R | `!textInput && !modalOpen` |
| Stage view | F11 | always |
| Leave Stage view | Escape | `stage && !modalOpen` (ADR-441) |
| Next visualizer (Stage view) | V | `stage && !textInput && !modalOpen` (ADR-470) |
| Next / previous Milkdrop preset (Stage view) | ] / [ | `stage && !textInput && !modalOpen` (ADR-479) |
| Settings | Ctrl+, | always |
| Undo | Ctrl+Z | `!textInput && !themeEditor` |
| Undo / redo a theme edit | Ctrl+Z / Ctrl+Shift+Z | `themeEditor && !textInput` |
| Remove from queue | Delete | `listFocus && hasSelection` |
| Remove from playlist / delete playlist | Delete | a playlist's track list / the sidebar playlists (ADR-075, ADR-079) |
| Move up / down in a playlist, Up Next or the sidebar playlists | Alt+↑ / Alt+↓ | `listFocus` |
| Rename playlist | F2 | sidebar playlists |
| Review queue: pick candidate 1–5 / accept / skip / next song / preview | 1–5 / Enter / S / N / P | `review && !textInput && !modalOpen` (ADR-170) |
| Move / extend / select all / clear in a track list | ↑ ↓ PageUp PageDown Ctrl+Home Ctrl+End (Shift extends) / Ctrl+A / Escape | `listFocus` |

## 3. Vim mode (optional)

Active when `vim && listFocus && !textInput`.

| Keys | Action |
|---|---|
| `j` / `k` | Move down / up |
| `gg` / `G` | First / last row |
| `/` | Search |
| `dd` | Remove from queue |
| `Enter` | Activate |

## 4. Rules

- The settings screen detects conflicts within the same `when` scope.
- Chords (for example `g g`) time out after 800 ms.
- Global (system-wide) shortcuts are separate and opt-in; see platform-notes.md for Wayland limits.
