# File naming and paths

Nusic builds every path that reaches the library. External tools only ever write ID-based names into a staging directory (ADR-004).

## 1. Templates

Syntax:

- `{field}` inserts a value.
- `{a|b}` falls back to `b` when `a` is empty.
- `[ … ]` is an optional segment, dropped if any field inside it is empty.
- `{track:02}` zero-pads.
- `{discprefix}` renders `<disc>-` only when the album has more than one disc (a disc total over 1, or a disc number over 1).
- The last component ends in `.{ext}`; a template that doesn't parse can't be saved (ADR-122).

Defaults (a `library`-scope setting, with a live preview in the UI):

| Case | Template |
|---|---|
| Album tracks | `{albumartist|artist}/{album}/{discprefix}[{track:02} - ]{title}.{ext}` (ADR-122) |
| Singles (no album) | `{artist}/Singles/{title}.{ext}` |

Fields: `artist` (primary), `artists`, `albumartist`, `album`, `title`, `track`, `disc`, `year`, `genre`, `ext`.

## 2. Sanitizer

Applied to each path component, in this order:

1. Unicode NFC. Remove C0 and C1 control characters and bidirectional controls (U+200E, U+200F, U+202A–U+202E, U+2066–U+2069).
2. Replace `/ \ : * ? " < > |` with `_`.
3. Trim whitespace and trailing dots; collapse inner whitespace.
4. Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `COM¹`–`COM³`, `LPT0`–`LPT9`, `LPT¹`–`LPT³`, with or without an extension) get a trailing `_` (ADR-576).
5. `.` and `..` are replaced; an empty component becomes `Unknown`.
6. Truncate to 200 UTF-8 bytes at a grapheme boundary, leaving room for a collision suffix and the extension. Warn when a full path would exceed 240 characters on Windows.
7. Detect collisions case-insensitively on every platform (libraries move between filesystems) and append ` (2)`, ` (3)`, ….
8. Final check: `realpath(parent)` must be inside `realpath(root)`. Otherwise abort the job with `SECURITY_PATH`.

The same rules apply on Linux and Windows so a library stays valid when moved or shared.

Property tests (fast-check): the output never contains a forbidden character, never escapes the root, and sanitizing twice changes nothing.

## 3. Staging and filing

- Each job writes only inside `userData/staging/<jobId>/`.
- Filing is an atomic move: same device → `rename`; across devices → copy to a temp name in the target folder, `fsync`, `rename`, then delete the staged file.
- Staging directories from dead jobs are removed at launch.
- Reorganizing existing files (after a template change or a tag edit) is always an explicit, previewed batch with undo, and never touches watched roots unless the user chose those files.
