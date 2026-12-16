# STATUS

_Last updated: (not started)_

## Current position

Phase 0 — Foundation, security baseline and spikes · next milestone: **0.1 Scaffold and tooling**

## Decisions for the maintainer

The spec assumes the default in each row until told otherwise. Items marked **blocking** must be answered before the milestone named.

| # | Decision | Default assumed | Blocking |
|---|---|---|---|
| 1 | `APP_ID` owner (`io.github.<owner>.nusic`) and repository URL (used in the User-Agent) | Placeholder | **0.5 packaging** |
| 2 | Scope: personal and non-commercial, possibly open-sourced later | Yes | — |
| 3 | Repository license | None yet; add before publishing | Before any public release |
| 4 | Default download format | MP3 V0 (Original available) | — |
| 5 | SponsorBlock trimming | Asked in onboarding, off until answered | — |
| 6 | Windows code signing | None (SmartScreen will warn) | Before distributing installers |
| 7 | Final tagline wording | "The new way to listen to music" | — |
| 8 | Who labels the matcher golden set (150+ items) | The maintainer, in milestone 3.2 | **3.2 gate** |
| 9 | Last.fm scrobbling with user-supplied key, or ListenBrainz only | Both offered | — |

## Done this session

- …

## In progress (exact next step)

- …

## Next up

- …

## Awaiting maintainer (`[manual]` checks)

| Milestone | Check | How to verify |
|---|---|---|
| | | |

## Blockers and questions

- …

## Known issues

- …

## Measurements

- Performance budgets (docs/spec/testing.md §8): …
- Matcher golden set: precision …, coverage …
