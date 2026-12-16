# Theming

_Stub. Filled in during Phase 6; started in milestone 0.4._

This document is the public reference for theme authors. Treat everything listed here as a public API: renames need a changelog entry.

## Tokens

List every CSS custom property with its purpose and default (generated from `tokens.css`).

## Selectors

Structural elements carry `data-ui="<name>"` and, where useful, `data-state="<state>"`. List each name here as it is introduced (for example `sidebar`, `track-row`, `now-playing`).

## Theme files

Format, inheritance (`extends`), light and dark variants, assets, limits. See `docs/spec/security.md` §7 for what a theme may contain.

## What themes cannot do

Run code, load remote resources, or restyle security prompts.
