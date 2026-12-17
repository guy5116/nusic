# Nusic on your desktop

The tray, the mini player, starting at login and system-wide keys (phase-5 §5.1). Every setting named here is under Settings → Desktop or Keyboard.

## Tray and close to tray

- The tray icon's menu shows what is playing, Play/Pause, Next, Previous, Show Nusic, the mini player and Quit. Clicking the icon shows the window.
- **Close to tray** keeps Nusic playing when you close the window. **Start minimized** starts it in the tray.
- On Linux the tray needs a panel that hosts StatusNotifierItem icons: KDE Plasma, Waybar's `tray` module, a GNOME extension such as AppIndicator, or a shell with its own tray. Nusic asks the session bus whether one is running, at launch and once a minute.
  - Without one, close to tray is off and Nusic says so; closing the window quits. Start minimized then starts minimized, which tiling compositors ignore, so the window shows.
- Starting Nusic again always brings its window back, whether it is hidden in the tray or not.
- **Tray icon:** a dark icon for a light panel or a light one for a dark panel. Automatic follows the system's dark mode, which may not match your panel.

## Mini player

Open it from the tray, the command palette ("Mini player") or its own window buttons. It has three layouts: a strip, the cover alone (controls show on hover), and one line of text. The layout button in the mini player cycles through them.

Wayland doesn't let apps place their windows or keep them on top, so the mini player's window title is always exactly `Nusic Mini`, for a compositor rule to match.

**Hyprland** (the Lua config, checked against Hyprland 0.57.2):

```lua
hl.window_rule({
    match = { title = "^(Nusic Mini)$" },
    float = true,
    pin   = true,
})
```

`pin` keeps it on every workspace, above tiled windows. Older Hyprland versions take the same two effects, float and pin, in their `windowrule` syntax.

**niri** (checked against the documentation of niri 26.04; needs 25.01 or later. niri has no always-on-top or pin):

```kdl
window-rule {
    match title="^Nusic Mini$"
    open-floating true
    default-floating-position x=24 y=24 relative-to="bottom-right"
}
```

On Windows, macOS and X11 the mini player stays on top unless you turn off **Keep the mini player on top**.

## Launch at login

- **Linux:** Nusic writes `~/.config/autostart/nusic.desktop` (or under `$XDG_CONFIG_HOME`) and removes it when you turn the setting off. It rewrites it at every launch, so a moved AppImage is followed. It never touches a file of that name that it didn't write.
- **Windows and macOS:** the system's login items.

## Keys outside the window

- **Media keys** work through MPRIS on Linux and the media overlay on Windows. Nothing to set up.
- **Global shortcuts** are off until you give them a key: Settings → Keyboard → Global play / pause key, and the next and previous keys. Use a modifier other than Shift alone, for example `Ctrl+Alt+P`. Media and volume keys can't be used here.
- **On Wayland** global shortcuts depend on the compositor, and often don't work. Bind keys in the compositor instead, to Nusic's command line or to `playerctl`:

```lua
-- Hyprland
hl.bind("SUPER + P", hl.dsp.exec_cmd("nusic --toggle"))
```

```kdl
// niri
binds {
    Mod+P { spawn "nusic" "--toggle"; }
}
```

`nusic --toggle`, `--next` and `--prev` reach the running Nusic. `playerctl -p chromium play-pause` also works, but may pick a Chromium browser instead.

## Launcher actions

The pacman and deb packages add Play/Pause and Next to Nusic's launcher menu. An AppImage doesn't, since its location is only known once it runs.

## Command line

A running Nusic receives these from a second `nusic` launch; without one, they start it.

| Command                              | Does                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `nusic --toggle`, `--next`, `--prev` | Play or pause, next, previous                                                                          |
| `nusic --play "<search>"`            | Plays the songs a library search finds, in its order                                                   |
| `nusic --add <link>`                 | Opens the import sheet with the link waiting; nothing is looked up until you press Look up             |
| `nusic --import <file>`              | Reads a playlist file (CSV, M3U, M3U8, XSPF, JSPF, JSON or a text list) into the Import playlists view |
| `nusic --status`                     | Prints one line of JSON and exits; never starts Nusic or shows its window                              |
| `nusic --safe-mode`                  | Starts in safe mode (docs/THEMING.md); quit a running Nusic first                                      |

`--status` prints `{"running":true,"state":"playing","trackId":12,"title":"…","artist":"…","position":81.4,"duration":213.6}`, with `state` `playing`, `paused` or `stopped`, and `{"running":false,"state":"stopped"}` when Nusic isn't running. Positions and lengths are in seconds. A Waybar module:

```json
"custom/nusic": {
  "exec": "nusic --status | jq -r 'if .state == \"stopped\" then \"\" else \"\\(.artist) – \\(.title)\" end'",
  "interval": 2,
  "on-click": "nusic --toggle"
}
```

On Windows, Nusic is a windowed program, so `--status` prints only when its output is captured, for example `nusic --status | more` or from a script.

## Links that open Nusic

`nusic://import?url=<link>` opens the import sheet with the link waiting, as `--add` does. Nothing else can be done through a `nusic://` link. The pacman and deb packages and the Windows installer register it; an AppImage and the Windows portable build don't.

## Dropping and the clipboard

- Drop folders, songs or a playlist file on the window. Nusic asks before it adds the folders (a song adds its folder) or reads the playlist file. Links dropped as text open the import sheet.
- **Offer links from the clipboard** (Settings → Import, off by default): when you switch to Nusic with a link on the clipboard, the import sheet opens showing it. The clipboard is read only at that moment.
