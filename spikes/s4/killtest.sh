#!/usr/bin/env bash
# Does a SIGKILL of the onefile process group leave its _MEI extraction dir behind?
source /home/lucian/Claude/nusic/spikes/s4/env.sh
T=/home/lucian/Claude/nusic/spikes/s4/out/toolhome/tmp
mkfifo "$T/stdin.fifo"
setsid env -i TMPDIR="$T" HOME="$S4/toolhome/home" PATH=/usr/bin:/bin \
  "$ONEFILE" --ignore-config --no-plugin-dirs --flat-playlist -J -a - < "$T/stdin.fifo" > /dev/null 2>&1 &
pid=$!
exec 3> "$T/stdin.fifo"      # hold the write end open so yt-dlp blocks reading stdin
sleep 3
echo "process group $pid: $(ps -o pid= -g "$pid" | tr '\n' ' ')"
echo "during run: $(du -sh "$T"/_MEI* | cut -f1)"
kill -9 -- "-$pid"; sleep 1; exec 3>&-
echo "after SIGKILL of the group: $(du -sh "$T"/_MEI* 2>/dev/null | cut -f1 || true)"
ls "$T"
rm -f "$T/stdin.fifo"
