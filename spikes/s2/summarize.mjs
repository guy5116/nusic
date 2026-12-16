// Prints the S2 result tables (markdown) from spikes/s2/out/results.json.
import { readFileSync } from 'node:fs';

const r = JSON.parse(readFileSync(new URL('./out/results.json', import.meta.url), 'utf8'));
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((x) => `| ${x.join(' | ')} |`)].join('\n');
const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const out = [];

out.push(`Electron ${r.meta.electron} / Chrome ${r.meta.chrome}, ${r.meta.platform}, ${r.meta.date}`);
out.push(`Device ${r.env.deviceSampleRate} Hz, baseLatency ${r.env.baseLatencyMs} ms, outputLatency ${r.env.outputLatencyMs} ms (latencyHint playback)`);
out.push(`AudioDecoder.isConfigSupported: ${JSON.stringify(r.env.audioDecoderSupport)}; worklet from 'self': ${r.env.worklet_self}; blob: worklet: ${r.env.worklet_blob}; crossOriginIsolated: ${r.env.crossOriginIsolated}`);

out.push('\n### decodeAudioData: frames and where the signal starts (gapless-1; gapless-2 identical)');
out.push(table(['file', 'ctx rate', 'frames', 'expected', 'lead', 'trail'],
  r.decode.filter((d) => d.file.startsWith('gapless-1')).map((d) => [d.file, d.ctxRate, d.frames, d.expected, d.lead, d.trail])));

out.push('\n### (b) decode first, rendered offline: join gapless-1 → gapless-2');
out.push(table(['format', 'ctx rate', 'self-trim', 'gap (samples)', 'gap (ms)', 'disturbed', 'max resid', 'step ratio'],
  r.join.map((j) => [j.fmt, j.ctxRate, j.selfTrim ? 'yes' : 'no', j.gap, j.gapMs, j.disturbed, j.maxResidRel, j.stepRatio])));

out.push('\n### Live captures (device rate)');
out.push(table(['approach', 'format', 'gap (samples)', 'gap (ms)', 'kind', 'step ratio'], [
  ...r.live.bLive.map((j) => ['b buffer→buffer', j.fmt, j.gap, j.gapMs, j.kind, j.stepRatio]),
  ...r.live.a1ElementToBuffer.map((j) => [`a1 element→buffer at boundary (rep ${j.rep})`, j.fmt, j.gap, j.gapMs, j.kind, j.stepRatio]),
  ...r.webcodecs.join.map((j) => [`c WebCodecs+worklet, self-trim ${j.selfTrimFromLameTag ? 'on' : 'off'}`, j.fmt, j.gap, j.gapMs, j.kind, j.stepRatio]),
]));
out.push('\nSame-track handoff element → buffer mid-track (misalignment, frames @ device rate):');
out.push(table(['method', 'file', 'misalignment (frames)', 'ms'], [
  ...r.live.a2Handoff.map((h) => ['naive (beep grid)', h.file, h.misalignFrames[0], h.misalignMs[0]]),
  ...r.align.rows.map((a) => [`${a.mode} (noise xcorr)`, 'long-5min-16-44.flac', a.misalignFrames, a.misalignMs]),
]));
out.push(`Limiter pre-delay measured: ${r.align.limiterDelayFrames} frames. Correlation step took ${r.align.rows.filter((a) => a.xcorrMs).map((a) => a.xcorrMs).join(' / ')} ms (incl. waiting for the 2048-frame capture).`);

out.push('\n### Click → audio (median of 3; render = call → first frame rendered by the graph, audible = via getOutputTimestamp)');
const groups = {};
for (const x of [...r.latency.rows, ...r.webcodecs.latency]) (groups[`${x.approach}|${x.file}`] ??= []).push(x);
out.push(table(['approach', 'file', 'render ms', 'audible ms', 'decode ms', 'decode × realtime'],
  Object.entries(groups).map(([k, xs]) => {
    const [a, f] = k.split('|');
    const dec = xs[0].decodeMs != null;
    return [a, f, med(xs.map((x) => x.renderMs)), med(xs.map((x) => x.audibleMs)), dec ? med(xs.map((x) => x.decodeMs)) : '', dec ? med(xs.map((x) => x.realtimeX)) : ''];
  })));
out.push('\nOutput latency per latencyHint (element, 5-min MP3):');
out.push(table(['latencyHint', 'baseLatency ms', 'outputLatency ms', 'audible ms'], r.hints.map((h) => [h.latencyHint, h.baseLatencyMs, h.outputLatencyMs, h.elementAudibleMs.join(' / ')])));

out.push('\n### Memory (renderer RSS while holding decoded 5-min tracks at 48 kHz)');
out.push(table(['held', 'file', 'PCM MB', 'RSS MB', 'Δ from base MB'], r.memory.rows.map((m) => [m.held, m.file, m.pcmMB, m.rssMB, m.deltaFromBaseMB])));
out.push(`Base ${r.memory.baseRssMB} MB; after release + gc ${r.memory.afterReleaseRssMB} MB.`);
console.log(out.join('\n'));
