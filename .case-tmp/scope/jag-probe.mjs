// 毛刺诊断第一步：片尾署名那段音频到底长什么样。
//   · 看频谱：字是「高频载波描出来的」还是「低频扫出来的」—— 决定采样密度够不够（欠采样会走样成毛刺）。
//   · 看相邻采样位移分布：跳跃段（两笔之间瞬移）占多少。
// 用法：node .case-tmp/scope/jag-probe.mjs [中心秒] [窗ms]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => path.join(root, 'src', p);
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const { parseWav, wavSample } = await import('file://' + src('objects/wav-pcm.js').replace(/\\/g, '/'));
const { unpackProject } = await import('file://' + src('project/project-file.js').replace(/\\/g, '/'));

const args = process.argv.slice(2);
const TC = Number(args[0] ?? 276.2);
const WIN = Number(args[1] ?? 200);

const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const { doc, audio } = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = doc.audios.find((x) => x.name === 'Primer');
const bytes = audio.get(a0.id);
const wav = parseWav(bytes);
console.log(`素材 ${wav.channels}ch ${wav.rate}Hz ${wav.frames} 帧 = ${(wav.frames / wav.rate).toFixed(1)}s`);

const rate = wav.rate;
const at = (ms, ch) => {
  const i = Math.floor(ms / 1000 * rate);
  return i >= 0 && i < wav.frames ? wavSample(wav, bytes, i, ch) : 0;
};

// —— ① 频谱：窗内 FFT（汉宁窗，取 2 的幂）——
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
        const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
      }
    }
  }
}

const N = 16384;
const re = new Float64Array(N), im = new Float64Array(N);
const startMs = TC * 1000 - (N / 2) / rate * 1000;
for (let i = 0; i < N; i++) {
  const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  re[i] = at(startMs + i / rate * 1000, 0) * w;
}
fft(re, im);
const mag = new Float64Array(N / 2);
for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
let total = 0;
for (let k = 1; k < N / 2; k++) total += mag[k] * mag[k];
const bands = [[0, 2000], [2000, 5000], [5000, 10000], [10000, 20000], [20000, 30000], [30000, 45000], [45000, 96000]];
console.log(`\n① 频谱（中心 ${TC}s，${((N / rate) * 1000).toFixed(0)}ms 窗，192kHz 下最高 ${(rate / 2000).toFixed(0)}kHz）`);
for (const [f0, f1] of bands) {
  let s = 0;
  for (let k = Math.ceil(f0 * N / rate); k < Math.min(N / 2, f1 * N / rate); k++) s += mag[k] * mag[k];
  const pct = total > 0 ? (s / total * 100) : 0;
  const bar = '#'.repeat(Math.round(pct / 2));
  console.log(`   ${String(f0).padStart(5)}–${String(f1).padStart(5)}Hz  ${pct.toFixed(2).padStart(6)}%  ${bar}`);
}

// —— ② 相邻采样位移（跳过多少采样算一笔之间的瞬移）——
// 采样步长 stp 换算成「跳过多少个原始采样」，看位移分布 —— 我们真正读到的就是 stp 网格上的点。
console.log('\n② 用不同采样步长（= segs 决定）读出来的位移分布');
const segsList = [2880, 5000, 8000, 10560, 21120];
const winMs = 110;
for (const segs of segsList) {
  const stp = winMs / segs;
  const skip = stp / 1000 * rate;
  const ds = [];
  let px = at((TC * 1000) - winMs, 0), py = at((TC * 1000) - winMs, 1);
  for (let m = (TC * 1000) - winMs + stp; m <= TC * 1000; m += stp) {
    const x = at(m, 0), y = at(m, 1);
    ds.push(Math.hypot(x - px, y - py));
    px = x; py = y;
  }
  ds.sort((a, b) => a - b);
  const q = (p) => ds[Math.min(ds.length - 1, Math.floor(ds.length * p))];
  const med = q(0.5);
  let jump = 0;
  for (const d of ds) if (d > 6 * med) jump++;
  console.log(`   segs=${String(segs).padStart(5)} stp=${stp.toFixed(4)}ms 跳过 ${skip.toFixed(1)} 个原始采样`
    + `  中位位移 ${med.toFixed(5)}  p90 ${q(0.9).toFixed(5)}  p99 ${q(0.99).toFixed(5)}  max ${q(1).toFixed(5)}`
    + `  跳跃段(>6×中位)占比 ${(jump / ds.length * 100).toFixed(2)}%`);
}
process.exit(0);
