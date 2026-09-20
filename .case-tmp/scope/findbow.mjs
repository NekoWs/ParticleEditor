// 找「蝴蝶结」时刻：蝴蝶结是 X:Y 频率比接近 1:2 的李萨如图形，所以直接扫全曲找这个比值。
//
// 每 1s 取 200ms 立体声，分别对 X（左）Y（右）做 DFT，取幅度谱峰值频率 fX / fY：
//   · 比值 2.00（Y 是 X 的两倍频，或反过来）→ 可能的蝴蝶结/8 字形；
//   · 两声道都有足够幅度（不然是静音或单侧信号）。
// 再用「谱峰集中度」判断是不是干净的正弦（噪声没有明显单峰）。
//
// 用法：node .case-tmp/scope/findbow.mjs [--from=0] [--to=356] [--step=1] [--win=200]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const num = (k, d) => Number((args.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3)) || d;
const FROM = num('from', 0), TO = num('to', 356), STEP = num('step', 1);
const SR = 96000;
const RAW = path.join(root, '.case-tmp', 'scope', 'tmp', 'primer-96k.raw');
const buf = fs.readFileSync(RAW);
const frames = Math.floor(buf.length / 4);

// 单声道 DFT 峰值：只用 N=16384 点（170ms@96k），Hamming 窗
const N = 16384;
const win = new Float64Array(N);
for (let i = 0; i < N; i++) win[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (N - 1));
function peakFreq(tSec, ch) {
  const i0 = Math.round(tSec * SR);
  if (i0 + N > frames) return null;
  const stepHz = SR / N;   // 只要峰在哪，逐频点扫 0~20kHz 就够（全 DFT 太慢）
  let mean = 0;
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) { x[i] = buf.readInt16LE((i0 + i) * 4 + ch * 2) / 32768; mean += x[i]; }
  mean /= N;
  for (let i = 0; i < N; i++) x[i] = (x[i] - mean) * win[i];
  let best = 0, bestMag = 0, total = 0;
  const K = Math.floor(20000 / stepHz);
  for (let k = 1; k < K; k++) {
    const w = 2 * Math.PI * k / N;
    let sr = 0, si = 0;
    for (let i = 0; i < N; i += 4) { const a = w * i; sr += x[i] * Math.cos(a); si -= x[i] * Math.sin(a); }
    const mg = sr * sr + si * si;
    total += mg;
    if (mg > bestMag) { bestMag = mg; best = k; }
  }
  return { f: best * stepHz, mag: Math.sqrt(bestMag / N), conc: bestMag / (total / K) };
}

console.log(`扫 ${FROM}~${TO}s（步长 ${STEP}s，窗 ${(N / SR * 1000).toFixed(0)}ms）找 X:Y 频率比接近 2 的时刻`);
console.log('  时刻s     fX Hz     fY Hz   比值     幅度X    幅度Y   集中度X  集中度Y');
const rows = [];
for (let t = FROM; t <= TO; t += STEP) {
  const px = peakFreq(t, 0), py = peakFreq(t, 1);
  if (!px || !py || px.f < 20 || py.f < 20) continue;
  const ratio = Math.max(px.f, py.f) / Math.min(px.f, py.f);
  const near2 = Math.abs(ratio - 2) / 2;                     // 离 2 倍频差多少
  const ok = Math.min(px.mag, py.mag) > 0.002 && Math.min(px.conc, py.conc) > 4;
  rows.push({ t, fX: px.f, fY: py.f, ratio, near2, mX: px.mag, mY: py.mag, cX: px.conc, cY: py.conc, ok });
}
const good = rows.filter((r) => r.ok && r.near2 < 0.06).sort((a, b) => a.near2 - b.near2);
console.log(`\n最接近 2 倍频、且两声道都有明显单峰的 ${Math.min(20, good.length)} 个时刻：`);
for (const r of good.slice(0, 20)) {
  console.log(`  ${String(r.t).padStart(5)}  ${r.fX.toFixed(0).padStart(8)}  ${r.fY.toFixed(0).padStart(8)}  ${r.ratio.toFixed(3)}  ` +
    `${r.mX.toFixed(4)}  ${r.mY.toFixed(4)}  ${r.cX.toFixed(1).padStart(7)}  ${r.cY.toFixed(1).padStart(7)}`);
}
console.log(`\n两声道都有幅度、比值任意的时刻分布（每 20s 计数）：`);
const b = new Map();
for (const r of rows.filter((r) => r.ok)) b.set(Math.floor(r.t / 20) * 20, (b.get(Math.floor(r.t / 20) * 20) || 0) + 1);
console.log('  ' + [...b.entries()].sort((x, y) => x[0] - y[0]).map(([k, v]) => `${k}s:${v}`).join('  '));
