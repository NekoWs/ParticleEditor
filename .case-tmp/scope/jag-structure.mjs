// 看片尾署名那段「笔在干什么」：瞬时频率 + 包络。
// 用法：node .case-tmp/scope/jag-structure.mjs [中心秒]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const f = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { parseWav, wavSample } = await import(f('objects/wav-pcm.js'));
const { unpackProject } = await import(f('project/project-file.js'));

const TC = Number(process.argv[2] ?? 276.2);
const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const { doc, audio } = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = doc.audios.find((x) => x.name === 'Primer');
const bytes = audio.get(a0.id);
const wav = parseWav(bytes);
const rate = wav.rate;
const s = (i, ch) => wavSample(wav, bytes, i, ch);

const i0 = Math.floor((TC * 1000 - 200) / 1000 * rate);
const N = Math.floor(rate * 0.4);          // 400ms
const L = new Float64Array(N), R = new Float64Array(N);
for (let i = 0; i < N; i++) { L[i] = s(i0 + i, 0); R[i] = s(i0 + i, 1); }

// ① 过零率估「笔每秒来回多少次」：先减掉 2ms 滑动均值（去慢变 = 去字形路径），数过零
function smooth(x, w) {
  const out = new Float64Array(x.length);
  let acc = 0;
  for (let i = 0; i < x.length; i++) {
    acc += x[i];
    if (i >= w) acc -= x[i - w];
    out[i] = acc / Math.min(i + 1, w);
  }
  return out;
}
function stats(name, x) {
  const slow = smooth(x, Math.round(rate * 0.002));
  let zc = 0, hf = 0;
  for (let i = 1; i < x.length; i++) {
    const a = x[i] - slow[i], b = x[i - 1] - slow[i - 1];
    if ((a >= 0) !== (b >= 0)) zc++;
    hf += a * a;
  }
  let rms = 0;
  for (let i = 0; i < x.length; i++) rms += x[i] * x[i];
  rms = Math.sqrt(rms / x.length);
  console.log(`${name}: RMS ${rms.toFixed(4)}  2ms以上高频 RMS ${Math.sqrt(hf / x.length).toFixed(4)}`
    + `  过零率 ${(zc / 2 / (N / rate)).toFixed(0)} 次/秒 → 主频约 ${(zc / 2 / (N / rate)).toFixed(0)}Hz`
    + `  每毫秒震荡 ${(zc / 2 / (N / rate) / 1000).toFixed(1)} 次`);
}
console.log(`中心 ${TC}s，窗 ${(N / rate * 1000).toFixed(0)}ms`);
stats('左声道', L);
stats('右声道', R);

// ② 一次「字形笔画」的精细结构：取最中间 3ms，打印 x/y 的轨迹长度与净位移
const c = Math.floor(N / 2);
for (const spanMs of [1, 3, 10]) {
  const n = Math.round(rate * spanMs / 1000);
  let path = 0, dx = 0, dy = 0;
  for (let i = 1; i < n; i++) {
    const ax = L[c + i] - L[c + i - 1], ay = R[c + i] - R[c + i - 1];
    path += Math.hypot(ax, ay);
  }
  dx = Math.abs(L[c + n] - L[c]); dy = Math.abs(R[c + n] - R[c]);
  console.log(`  ${String(spanMs).padStart(2)}ms：路径长 ${path.toFixed(4)}  净位移 (${dx.toFixed(4)}, ${dy.toFixed(4)})  净/路径 ${(Math.hypot(dx, dy) / path * 100).toFixed(1)}%`);
}

// ③ 不同时间尺度上的「笔迹范围」：包络有多大、抖动有多大
console.log('③ 不同时间尺度上的笔迹包围盒（音频单位；字形笔画尺度量级 ~0.02，整行字 ~0.6）');
for (const spanMs of [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 110]) {
  const n = Math.max(2, Math.round(rate * spanMs / 1000));
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, path = 0;
  for (let i = 0; i < n; i++) {
    const x = L[c + i], y = R[c + i];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (i) path += Math.hypot(x - L[c + i - 1], y - R[c + i - 1]);
  }
  const w = (x1 - x0) * 8 * 133, h = (y1 - y0) * 8 * 133;
  console.log(`   ${String(spanMs).padStart(5)}ms  包围盒 ${(x1 - x0).toFixed(4)}×${(y1 - y0).toFixed(4)}`
    + ` = 屏上 ${w.toFixed(0)}×${h.toFixed(0)}px  路径长 ${path.toFixed(3)}  路径/包围盒对角线 ${(path / Math.hypot(x1 - x0, y1 - y0)).toFixed(1)}`);
}

// ④ 相邻原始采样位移分布（真正的「一跳」有多大）
const ds = [];
for (let i = 1; i < N; i++) ds.push(Math.hypot(L[i] - L[i - 1], R[i] - R[i - 1]));
ds.sort((a, b) => a - b);
const q = (p) => ds[Math.min(ds.length - 1, Math.floor(ds.length * p))];
console.log(`④ 相邻原始采样(1/192ms=5.2µs)位移：中位 ${q(0.5).toFixed(5)} p90 ${q(0.9).toFixed(5)} p99 ${q(0.99).toFixed(5)} max ${q(1).toFixed(5)}`);
console.log(`   中位位移对应的世界长度 = ${(q(0.5) * 8 * 133).toFixed(2)}px（gain=8, PPU=133）`);
process.exit(0);
