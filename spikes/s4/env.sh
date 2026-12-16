# Scrubbed environment per ytdlp-runner.md §2. Source it, then call `ytenv <cmd...>`.
S4=/home/lucian/Claude/nusic/spikes/s4/out
ONEFILE=$S4/bin/ytdlp-2026.12.12/yt-dlp_linux
UNPACKED=$S4/bin/ytdlp-2026.12.12/unpacked/yt-dlp_linux
DENO=$S4/bin/deno-2.9.9/x/deno
ytenv() {
  env -i \
    HOME=$S4/toolhome/home XDG_CONFIG_HOME=$S4/toolhome/config XDG_CACHE_HOME=$S4/toolhome/cache \
    TMPDIR=$S4/toolhome/tmp PATH=/usr/bin:/bin LANG=C.UTF-8 \
    DENO_DIR=$S4/toolhome/deno-cache DENO_NO_UPDATE_CHECK=1 \
    "$@"
}
COMMON="--ignore-config --no-plugin-dirs --cache-dir $S4/toolhome/ytcache --socket-timeout 30"
