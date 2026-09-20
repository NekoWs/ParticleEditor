// 量「逐采样位移」的分布：署名那段是扫描式的（笔画慢、笔画间跳跃快），
// 要用速度压暗把跳跃抹掉才能读出字。这里给出 |Δ| 的分位数，用来标定 velK。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm, pcmSampleAt } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);

const CASES = [
  { name: 'Primer I 20s（图形）', file: '1.ogg', at: 20000, win: 30 },
  { name: 'Primer II 18s（图形）', file: '2.ogg', at: 18000, win: 30 },
  { name: 'Primer III 28.2s（署名）', file: '3.ogg', at: 28200, win: 40 },
  { name: 'Primer III 24s（云）', file: '3.ogg', at: 24000, win: 30 },
];

const entries = {};
for (const c of CASES) {
  if (entries[c.file]) continue;
  const raw = fs.readFileSync(path.join(here, 'sections', c.file));
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const chans = [];
  for (let ch = 0; ch < buf.numberOfChannels; ch++) chans.push(buf.getChannelData(ch));
  entries[c.file] = setAssetPcm(c.file, chans, buf.sampleRate, buf);
}

const pct = (arr, p) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
for (const c of CASES) {
  const e = entries[c.file];
  const N = 4000;
  let sum = 0;
  const xs = new Float64Array(N), ys = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const t = c.at - c.win + (k / (N - 1)) * c.win;
    xs[k] = pcmSampleAt(e, t, 0);
    ys[k] = pcmSampleAt(e, t, 1);
    sum += xs[k];
  }
  const ox = sum / N;
  const d = [];
  for (let k = 1; k < N; k++) d.push(Math.hypot(xs[k] - xs[k - 1], ys[k] - ys[k - 1]));
  console.log(`${c.name}  |Δ| p10=${pct(d, 0.1).toFixed(4)} p50=${pct(d, 0.5).toFixed(4)} p90=${pct(d, 0.9).toFixed(4)} p99=${pct(d, 0.99).toFixed(4)} max=${pct(d, 1).toFixed(4)}` +
    `   → 亮度对比(1/(1+velK·p90) vs 1/(1+velK·p50)): velK=40 → ${(1 / (1 + 40 * pct(d, 0.5))).toFixed(3)}/${(1 / (1 + 40 * pct(d, 0.9))).toFixed(3)}` +
    `  velK=150 → ${(1 / (1 + 150 * pct(d, 0.5))).toFixed(3)}/${(1 / (1 + 150 * pct(d, 0.9))).toFixed(3)}`);
}
process.exit(0);
