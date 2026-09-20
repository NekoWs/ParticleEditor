// 用无损 96k 段落重新量「重复周期」：触发式显示要靠它把窗口对齐到一个周期上。
// 打印每个 lag 处的对位距离，以及细扫后的最佳周期。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm, pcmSampleAt } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);

const PROBE = [
  { name: 'I  local 4s', file: '1.wav', at: 4000 },
  { name: 'I  local 12s', file: '1.wav', at: 12000 },
  { name: 'II local 8s', file: '2.wav', at: 8000 },
  { name: 'III local 2s', file: '3.wav', at: 2000 },
  { name: 'III local 10s（署名）', file: '3.wav', at: 10000 },
];

const entries = {};
for (const p of PROBE) {
  if (entries[p.file]) continue;
  const raw = fs.readFileSync(path.join(here, 'sections', p.file));
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const chans = [];
  for (let ch = 0; ch < buf.numberOfChannels; ch++) chans.push(buf.getChannelData(ch));
  entries[p.file] = { e: setAssetPcm(p.file, chans, buf.sampleRate, buf), rate: buf.sampleRate };
  console.log(`${p.file}: ${(buf.sampleRate / 1000).toFixed(0)}kHz`);
}

function dist(e, prog, lag, K = 6) {
  let acc = 0;
  for (let j = 0; j < K; j++) {
    const off = lag * j / K;
    const dx = pcmSampleAt(e, prog - off, 0) - pcmSampleAt(e, prog - lag - off, 0);
    const dy = pcmSampleAt(e, prog - off, 1) - pcmSampleAt(e, prog - lag - off, 1);
    acc += dx * dx + dy * dy;
  }
  return Math.sqrt(acc / K);
}

for (const p of PROBE) {
  const { e, rate } = entries[p.file];
  // 粗扫 2..120ms
  let best = { lag: 0, d: 99 };
  const rows = [];
  for (let lag = 2; lag <= 120; lag += 0.5) {
    const d = dist(e, p.at, lag);
    if (d < best.d) best = { lag, d };
    if (Math.abs(lag - Math.round(lag)) < 1e-9 && lag % 5 === 0) rows.push(`${lag}:${d.toFixed(3)}`);
  }
  // 细扫最佳附近
  let fine = best;
  for (let lag = Math.max(1, best.lag - 1); lag <= best.lag + 1; lag += 0.01) {
    const d = dist(e, p.at, lag);
    if (d < fine.d) fine = { lag, d };
  }
  console.log(`${p.name}  周期≈${fine.lag.toFixed(2)}ms (距离 ${fine.d.toFixed(4)})  粗扫: ${rows.join(' ')}`);
}
process.exit(0);
