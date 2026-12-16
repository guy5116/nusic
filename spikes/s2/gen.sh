#!/usr/bin/env bash
# Extra S2 fixtures (generated, no copyrighted audio) into spikes/s2/out/.
# Same split as scripts/gen-fixtures.ts: one 441 Hz sine cut at sample 132300 (3 s @ 44.1 kHz).
set -euo pipefail
out="$(dirname "$0")/out"; mkdir -p "$out"
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
src=(-f lavfi -i 'sine=frequency=441:duration=6:sample_rate=44100' -ac 2)
split() { # $1 = ext, rest = codec args
  local ext=$1; shift
  ff "${src[@]}" -af 'atrim=start_sample=0:end_sample=132300' "$@" "$out/gapless-1.$ext"
  ff "${src[@]}" -af 'atrim=start_sample=132300:end_sample=264600,asetpts=PTS-STARTPTS' "$@" "$out/gapless-2.$ext"
}
split m4a -c:a aac -b:a 128k
split opus -c:a libopus -b:a 128k
split ogg -c:a libvorbis -q:a 5
split cbr.mp3 -c:a libmp3lame -b:a 320k
# No gapless metadata: what happens when there is nothing to trim from?
split noxing.mp3 -c:a libmp3lame -q:a 2 -write_xing 0
split noelst.m4a -c:a aac -b:a 128k -use_editlist 0

# 5-minute "music-like" stereo bed (pink noise + chord) for decode-time and memory numbers.
bed=(-f lavfi -i 'anoisesrc=color=pink:amplitude=0.2:sample_rate=44100:duration=300'
     -f lavfi -i 'sine=f=220:sample_rate=44100:duration=300' -f lavfi -i 'sine=f=277:sample_rate=44100:duration=300'
     -filter_complex '[0][1][2]amix=inputs=3,pan=stereo|c0=c0|c1=0.9*c0' )
ff "${bed[@]}" -c:a libmp3lame -q:a 0 "$out/long-5min-v0.mp3"
ff "${bed[@]}" -c:a libmp3lame -b:a 320k "$out/long-5min-320.mp3"
ff "${bed[@]}" -c:a flac "$out/long-5min-16-44.flac"
ff "${bed[@]}" -c:a flac -sample_fmt s32 -ar 96000 "$out/long-5min-24-96.flac"
ff "${bed[@]}" -c:a aac -b:a 256k "$out/long-5min-256.m4a"
ff "${bed[@]}" -c:a libopus -b:a 160k "$out/long-5min-160.opus"
ls -la "$out"
