#!/usr/bin/env bash
# Usage: search.sh <onefile|unpacked> <name> [extra yt-dlp args...] -- <target> [<target>...]
# Targets are search URLs or ytsearchN: strings; several targets = one process, one JSON line each.
# Writes out/search/<name>.json (stdout), <name>.log (stderr), appends wall ms to out/search/timings.tsv.
set -u
source /home/lucian/Claude/nusic/spikes/s4/env.sh
flavor=$1 name=$2; shift 2
extra=(); while [ "$1" != -- ]; do extra+=("$1"); shift; done; shift
bin=$ONEFILE; [ "$flavor" = unpacked ] && bin=$UNPACKED
mkdir -p "$S4/search"
t0=$(date +%s%N)
ytenv "$bin" $COMMON "${extra[@]}" --flat-playlist -I :10 -J -- "$@" > "$S4/search/$name.json" 2> "$S4/search/$name.log"
rc=$?
ms=$(( ($(date +%s%N) - t0) / 1000000 ))
printf '%s\t%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$flavor" "$name" "$rc" "$ms" >> "$S4/search/timings.tsv"
echo "$flavor $name rc=$rc ${ms}ms"
