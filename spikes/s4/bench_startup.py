"""Startup latency of yt-dlp flavors: `--version`, cold (page cache evicted) and warm.
Usage: python3 -I bench_startup.py <runs> <label>=<binary> [...]
Cold = posix_fadvise(DONTNEED) on every file of the build (no root needed) before each run."""
import os, statistics, subprocess, sys, time

S4 = '/home/lucian/Claude/nusic/spikes/s4/out'
ENV = {'HOME': f'{S4}/toolhome/home', 'XDG_CONFIG_HOME': f'{S4}/toolhome/config',
       'XDG_CACHE_HOME': f'{S4}/toolhome/cache', 'TMPDIR': f'{S4}/toolhome/tmp',
       'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}

def evict(binary):
    root = os.path.dirname(binary)
    paths = [binary] if os.path.basename(root) != 'unpacked' else [
        os.path.join(d, f) for d, _, fs in os.walk(root) for f in fs]
    for p in paths:
        fd = os.open(p, os.O_RDONLY)
        try: os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
        finally: os.close(fd)

def run(binary):
    t = time.perf_counter()
    subprocess.run([binary, '--ignore-config', '--no-plugin-dirs', '--version'],
                   env=ENV, check=True, capture_output=True)
    return (time.perf_counter() - t) * 1000

runs = int(sys.argv[1])
for spec in sys.argv[2:]:
    label, binary = spec.split('=', 1)
    cold = []
    for _ in range(runs):
        evict(binary); cold.append(run(binary))
    run(binary)  # prime
    warm = [run(binary) for _ in range(runs)]
    fmt = lambda xs: ' '.join(f'{x:.0f}' for x in xs)
    print(f'{label}\tcold median {statistics.median(cold):.0f} ms [{fmt(cold)}]\t'
          f'warm median {statistics.median(warm):.0f} ms [{fmt(warm)}]')
