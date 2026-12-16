"""Field coverage of flat search entries. Usage: python3 -I coverage.py <out/search dir>"""
import collections, json, pathlib, sys

d = pathlib.Path(sys.argv[1])
cov = collections.defaultdict(collections.Counter)   # source -> field -> non-null count
n = collections.Counter()
rows = []
for f in sorted(d.glob('q*.json')):
    for line in f.read_text().splitlines():
        pl = json.loads(line)
        src = 'ytm#songs' if pl['extractor'] == 'youtube:music:search_url' else 'ytsearch'
        ents = pl['entries']
        n[src] += len(ents)
        for e in ents:
            for k, v in e.items():
                if v not in (None, '', []) and not k.startswith('__'):
                    cov[src][k] += 1
        rows.append((f.stem, src, pl['title'], ents))

fields = sorted(set().union(*cov.values()), key=lambda k: (-sum(c[k] for c in cov.values()), k))
print('| field | ' + ' | '.join(f'{s} (n={n[s]})' for s in n) + ' |')
print('|---|' + '---|' * len(n))
for k in fields:
    print(f'| `{k}` | ' + ' | '.join(f'{cov[s][k]}/{n[s]}' for s in n) + ' |')

print('\n## Top 5 per query')
by_q = collections.defaultdict(dict)
for q, src, title, ents in rows:
    by_q[q][src] = (title, ents)
for q, srcs in by_q.items():
    yts_ids = {e['id'] for e in srcs.get('ytsearch', ('', []))[1]}
    for src, (title, ents) in srcs.items():
        print(f'\n### {q} {src}: {title}')
        for e in ents[:5]:
            print(f"- {e['id']} | {e.get('title')} | dur={e.get('duration')} | ch={e.get('channel')} "
                  f"| verified={e.get('channel_is_verified')} | views={e.get('view_count')}")
    if 'ytm#songs' in srcs and 'ytsearch' in srcs:
        ytm = [e['id'] for e in srcs['ytm#songs'][1]]
        print(f"overlap: YTM song ids also in ytsearch10: {sum(i in yts_ids for i in ytm)}/{len(ytm)}; "
              f"top-1 YTM song in ytsearch10: {ytm[0] in yts_ids if ytm else None}")
    if 'ytsearch' in srcs:
        ents = srcs['ytsearch'][1]
        topic = sum((e.get('channel') or '').endswith(' - Topic') for e in ents)
        art = sum((e.get('description') or '').startswith('Provided to YouTube by') for e in ents)
        print(f"ytsearch10: art tracks (description 'Provided to YouTube by'): {art}/{len(ents)}; "
              f"from '- Topic' channels: {topic}")
