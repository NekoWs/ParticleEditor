// 量「显示窗口幅度」vs「自动量程包络」：给自动增益选一个合适的包络长度。
// 逐点算：当前 30ms 窗口（去均值后）的幅度峰值、最近 120ms / 1.44s 的峰值、以及各自的增益。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm, pcmPeakAt, pcmSampleAt } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);

const WINDOW_MS = 30, POINTS = 1400, FILL = 1.85;
const SECTIONS = ['Primer I', 'Primer II', 'Primer III'];
const GLOBAL = [20000, 70000, 132000];   // 与离线预览用的时间点一致
const ST = [0, 52000, 104000];

const entries = [];
for (let i = 0; i < SECTIONS.length; i++) {
  const raw = fs.readFileSync(path.join(here, 'sections', `${i + 1}.ogg`));
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const chans = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
  entries.push(setAssetPcm('s' + i, chans, buf.sampleRate, buf));
}

const winAmp = (e, prog) => {
  const n = POINTS;
  let sx = 0, sy = 0;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const t = prog - (1 - k / (n - 1)) * WINDOW_MS;
    xs[k] = pcmSampleAt(e, t, 0);
    ys[k] = pcmSampleAt(e, t, 1);
    sx += xs[k]; sy += ys[k];
  }
  const ox = sx / n, oy = sy / n;
  let a = 0;
  for (let k = 0; k < n; k++) a = Math.max(a, Math.abs(xs[k] - ox), Math.abs(ys[k] - oy));
  return a;
};
const envMax = (e, prog, span, step) => {
  let m = 0;
  for (let t = prog - span; t < prog; t += step) m = Math.max(m, pcmPeakAt(e, t, step, 0), pcmPeakAt(e, t, step, 1));
  return m;
};

for (let i = 0; i < GLOBAL.length; i++) {
  const e = entries[i];
  const prog = GLOBAL[i] - ST[i];
  const cur = winAmp(e, prog);
  const e120 = envMax(e, prog, 120, 30);
  const e1440 = envMax(e, prog, 1440, 180);
  const g = (env) => Math.min(8, Math.max(1, FILL / Math.max(env, 0.02)));
  console.log(`${SECTIONS[i]} @${(prog / 1000).toFixed(1)}s 当前窗口幅度=${cur.toFixed(3)}` +
    `  120ms包络=${e120.toFixed(3)} (g=${g(e120).toFixed(2)} → 图形 ±${(cur * g(e120)).toFixed(2)})` +
    `  1.44s包络=${e1440.toFixed(3)} (g=${g(e1440).toFixed(2)} → 图形 ±${(cur * g(e1440)).toFixed(2)})`);
}
process.exit(0);
