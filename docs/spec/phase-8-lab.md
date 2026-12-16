# Phase 8 — Lab (stretch, à la carte)

Nothing here is required. Each item needs an ADR before work starts, and each must respect the hard rules in CLAUDE.md and the security spec.

| Idea | Notes |
|---|---|
| BPM and key detection | Mind licenses: Essentia.js is AGPL and aubio is GPL. Prefer an in-house onset and autocorrelation estimator, or keep these as optional external tools |
| Auto-DJ | BPM-aware crossfades, harmonic (Camelot) ordering, energy curves. Depends on BPM and key |
| Local radio | "More like this" from co-listening history, tags and audio features. No cloud |
| Mood map | A 2D scatter of the library that you can paint a playlist on |
| Streaming decode engine | WebCodecs + AudioWorklet: true streaming gapless with constant memory, which removes the decoded-buffer cap for long tracks. ADR-008 did not choose it. It needs Nusic's own demuxers (MP4, Ogg, FLAC), its own delay and padding trim (`AudioDecoder` trims nothing), an in-worklet resampler and seeking per format |
| Tool sandbox on Linux | Run yt-dlp and ffmpeg under bubblewrap: network allowed, filesystem limited to staging and tools |
| "Send to Nusic" browser extension | Uses the `nusic://` deep link, so it inherits the confirmation sheet |
| Export playlists to a service | Write a local playlist back to Spotify or YouTube Music. Needs write scopes and a clear consent screen |
| New-release radar | Check MusicBrainz for new releases by artists in the library; local notifications only |
| Internet radio | Play Icecast/SHOUTcast streams; no recording |
| Own-device streaming | A read-only, authenticated server so the user's own phone apps can play the library. This changes the "no redistribution" rule in CLAUDE.md and needs the maintainer's explicit decision first |
| Extension API | Only with a concrete need: sandboxed iframes, a message-based capability API, explicit permissions, no Node. Themes stay data-only regardless |
