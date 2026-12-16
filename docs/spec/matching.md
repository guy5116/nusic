# Matching engine

Turns an imported item (title, artists, maybe album, duration, ISRC) into the right downloadable source, or sends it to review.

## 1. Flow per item

1. **Library check.** If a library track matches (known source ID, ISRC, or normalized artist + title with duration within 3 s), mark the item `owned`. No search.
2. **Normalize** both sides (§2).
3. **Query** (§3) and fetch candidates with one yt-dlp YouTube search per query (ytdlp-runner.md §1, ADR-012). Cache results by normalized query for 30 days in `match_cache`.
4. **Score** each candidate (§4) and store the breakdown.
5. **Classify** (§5): `auto`, `review`, or `not_found`.

Searches run one at a time per source and draw from the rate budget.

## 2. Normalization

Applied to titles and artist names before comparison:

1. NFKC, lowercase, strip diacritics, unify quotes and dashes, collapse whitespace.
2. Pull out **bracketed and dash-suffixed segments**: anything in `()` or `[]`, and anything after a final ` - `. Only these segments are inspected for noise, featured artists and variant markers. The base title is left alone, so "Dancing with Myself", "Live and Let Die" and an artist named "Little Mix" are never misread.
3. Within those segments:
   - **Noise** is dropped: official video, official audio, lyric video, lyrics, audio, visualizer, HD, HQ, 4K, MV, explicit, clean, "remastered" with or without a year.
   - **Featured artists** (`feat.`, `ft.`, `featuring`, `with`) move into the artist set.
   - **Variant markers** are recorded: live, acoustic, remix, mix, edit, version, cover, karaoke, instrumental, sped up, slowed, reverb, nightcore, 8d, demo, unplugged, extended, radio edit.
4. For candidates, strip the artist name from the front of "Artist - Title" video titles before comparing titles, and strip " - Topic", "VEVO" and "Official" from channel names.
5. A candidate whose description starts with `Provided to YouTube by` is an **art track** (a YouTube Music song). Its snippet reads `Provided to YouTube by <label> <title> · <artist> · <artist> … <album> ℗ …` and is truncated.
   - Its artists are the ` · `-separated segments after the title. Compare the last one by prefix, because it runs into the album name.
   - Its channel name (for example `Release - Topic`) is not an artist.

## 3. Queries

Stop at the first query that yields a candidate scoring at or above the auto threshold. At most three searches per item.

| Order | Query | Used when |
|---|---|---|
| Q0 | The ISRC as a quoted string | The source provided one. Results still go through full scoring |
| Q1 | `{primary artist} {title} "provided to youtube by"` | Always |
| Q2 | `{title} {all artists}` | Q1 produced nothing above review |
| Q3 | `{title} {album}` | Album known and Q2 failed |

Q1's quoted phrase steers results toward art tracks (ADR-012); Q0, Q2 and Q3 are plain searches. `golden:eval` compares Q1 with and without the phrase.

## 4. Scoring

Each component is 0–1.

| Component | Weight | Value |
|---|---|---|
| Title | 0.35 | Token-set similarity (Jaro–Winkler over sorted tokens) of base titles |
| Artist | 0.25 | Best similarity between any source artist and the candidate's artists (art tracks, §2) or its cleaned channel name |
| Duration | 0.25 | Δ ≤ 2 s → 1.0; ≤ 5 s → 0.85; ≤ 10 s → 0.5; ≤ 20 s → 0.15. Search durations are whole seconds from the displayed length (±1 s) |
| Source type | 0.10 | Art track (§2) 1.0; verified channel whose cleaned name matches a source artist 0.7; other 0.3 |
| Album | 0.05 | Similarity of album names. Search results carry no album, so this is usually left out |

Rules:

- **Renormalize over what is known.** A component missing on either side (no duration in a text import, no album on a video) is left out, and the remaining weights are scaled to sum to 1. Missing data is never scored as 0 or 0.5.
- **Hard rejects:** duration difference over 20 s when both are known; a variant marker from {cover, karaoke, nightcore, 8d, sped up, slowed} on one side only.
- **Soft penalty:** any other variant marker on one side only subtracts 0.25.
- **Channel trust** (`channel_trust`): subtract up to 0.15 for channels the user has repeatedly rejected. Trust never raises a score above what the components give.
- Every component stores a short reason string for the review screen.

## 5. Classification

| Result | Condition |
|---|---|
| `auto` | Score ≥ 0.86 **and** at least one corroborating signal: duration within 5 s, an ISRC-led hit, or album similarity ≥ 0.9 |
| `review` | Score ≥ 0.62, or score ≥ 0.86 without corroboration |
| `not_found` | Everything else. The top candidates are still shown |

Thresholds are settings and are tuned on the golden set.

The corroboration rule exists because title and artist alone can't separate a studio track from a re-recording. Imports that carry neither duration, album nor ISRC (bare "Artist - Title" text) therefore land in review by design; say so in the import screen.

## 6. Different scripts

When the source and candidate titles are in different scripts (for example romanized versus native), title similarity is meaningless. Detect the mismatch and score on artist, duration, source type and album only; require duration corroboration for `auto`. Where an ISRC or MusicBrainz ID is known, use MusicBrainz aliases as extra title variants.

## 7. Tests

Unit tests must include these traps:

- "Dancing with Myself" (the word *with* in a base title)
- "Live and Let Die", "Live Forever" (variant word in a base title)
- Artist "Little Mix" (variant word in an artist name)
- A studio track versus its live, acoustic, sped-up and karaoke uploads
- Same title by two different artists
- A remaster with a 3-second duration difference
- A text-only item with no duration or album (must be `review`, never `auto`)
- A romanized source against a native-script candidate

The golden set and its workflow are in testing.md §6.
