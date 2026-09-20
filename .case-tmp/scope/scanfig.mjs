// 全曲找「干净图形」在哪：一次解码成裸 PCM（tmp/primer-96k.raw），之后全部在内存里扫。
//
// 判别依据：原片那个蝴蝶结是**一条闭合曲线被重复描了很多遍**，所以墨很浓
// （每个亮像素被命中很多次）；而「一团很密的曲线」是噪声/非周期内容，
// 墨摊在一个面上、每个像素只被命中一两次。所以扫描用两个数：
//   hitPerLit = 总命中 / 亮像素  → 越大越像「反复描一条线」
//   bbox      = 亮像素包围盒      → 图形占画面多大
// 这两条与图形长什么样无关，全曲扫一遍就能把「有图形的段落」挑出来。
//
// 用法：node .case-tmp/scope/scanfig.mjs [--win=20] [--step=1] [--from=0] [--to=356] [--sr=96000] [--top=30]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const num = (k, d) => Number((args.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3)) || d;
const WIN = num('win', 20);
const STEP = num('step', 1);
const FROM = num('from', 0);
const TO = num('to', 356);
const SR = num('sr', 96000);
const TOP = num('top', 30);
const DEBUG_RAW = args.includes('--raw');
const RAW = path.join(root, '.case-tmp', 'scope', 'tmp', 'primer-96k.raw');

const buf = fs.readFileSync(RAW);
const frames = Math.floor(buf.length / 4);          // 16 位 × 2 声道 = 每帧 4 字节
console.log(`裸 PCM ${(buf.length / 1048576).toFixed(1)}MB  ${frames} 帧  ${(frames / SR).toFixed(1)}s @${SR}Hz`);

const PANEL = 300;
const R_ = PANEL * 0.46, C = PANEL / 2;

function analyze(tSec) {
  const i0 = Math.round(tSec * SR);
  const n = Math.round(WIN * SR / 1000);
  if (i0 + n > frames) return null;
  const acc = new Uint16Array(PANEL * PANEL);
  let maxAbs = 0, sx = 0, sy = 0, ca = 0;
  // 交错立体声：一帧 4 字节（左 2 + 右 2），帧内偏移 0 / +2 —— 别把两个声道当成两个时刻
  for (let i = 0; i < n; i++) {
    const o = (i0 + i) * 4;
    const x = buf.readInt16LE(o) / 32768, y = buf.readInt16LE(o + 2) / 32768;
    const ax = x < 0 ? -x : x, ay = y < 0 ? -y : y;
    if (ax > maxAbs) maxAbs = ax;
    if (ay > maxAbs) maxAbs = ay;
    sx += x; sy += y;
    ca += (ax + ay) * 0.5;
  }
  if (DEBUG_RAW) console.log(`  [raw] t=${tSec} n=${n} ca=${ca} ca/n=${ca / n} maxAbs=${maxAbs} nNew=${n}`);
  if (maxAbs < 1e-4) return null;
  const ox = sx / n, oy = sy / n;
  const scale = 0.9 / maxAbs;
  for (let i = 0; i < n; i++) {
    const o = (i0 + i) * 4;
    const x = Math.round(C + (buf.readInt16LE(o) / 32768 - ox) * scale * R_);
    const y = Math.round(C - (buf.readInt16LE(o + 2) / 32768 - oy) * scale * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    const k = y * PANEL + x;
    if (acc[k] < 65000) acc[k]++;
  }
  let lit = 0, total = 0, pMax = 0;
  let minX = PANEL, maxX = -1, minY = PANEL, maxY = -1;
  for (let y = 0; y < PANEL; y++) {
    for (let x = 0; x < PANEL; x++) {
      const v = acc[y * PANEL + x];
      if (!v) continue;
      lit++; total += v;
      if (v > pMax) pMax = v;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (!lit) return null;
  return {
    tSec, hitPerLit: total / lit, lit, pMax,
    bw: maxX - minX + 1, bh: maxY - minY + 1,
    rms: ca / n, maxAbs,
  };
}

// --debug=时刻列表：把该时刻的原始量打印出来（核对量纲，别再被自己的脚本骗一次）
const DEBUG = (args.find((a) => a.startsWith('--debug=')) || '').slice(8);
if (DEBUG) {
  for (const tt of DEBUG.split(',').map(Number)) {
    const r0 = analyze(tt);
    if (r0) console.log(`DEBUG t=${tt} 平均|采样|=${r0.rms.toFixed(4)} 峰值=${r0.maxAbs.toFixed(4)} 命中/亮像素=${r0.hitPerLit.toFixed(2)} 亮像素=${r0.lit} n=${Math.round(WIN * SR / 1000)}`);
  }
  process.exit(0);
}

const rows = [];
for (let t = FROM; t <= TO; t += STEP) {
  const r = analyze(t);
  if (r) rows.push(r);
}
const sorted = [...rows].sort((a, b) => b.hitPerLit - a.hitPerLit);
console.log(`\n窗口 ${WIN}ms，扫了 ${rows.length} 个时刻。墨最浓（最像「反复描一条闭合线」）的前 ${TOP} 个：`);
console.log('   时刻s  命中/亮像素  亮像素  峰值  bbox      平均幅度');
for (const r of sorted.slice(0, TOP)) {
  console.log(`  ${r.tSec.toFixed(0).padStart(6)}  ${r.hitPerLit.toFixed(2).padStart(10)}  ${String(r.lit).padStart(6)}  ${String(r.pMax).padStart(4)}  ${String(r.bw).padStart(3)}×${String(r.bh).padStart(3)}  ${r.rms.toFixed(4)}`);
}
// 反向：墨最薄（一团散点，完全没成形）的时刻
console.log(`\n墨最薄（散点云）的前 8 个：`);
for (const r of sorted.slice(-8).reverse()) {
  console.log(`  ${r.tSec.toFixed(0).padStart(6)}  ${r.hitPerLit.toFixed(2).padStart(10)}  ${String(r.lit).padStart(6)}  ${String(r.pMax).padStart(4)}  ${String(r.bw).padStart(3)}×${String(r.bh).padStart(3)}  ${r.rms.toFixed(4)}`);
}
// 分段平均：把全曲每 10s 一块，看哪几块「有图形」
console.log(`\n每 10s 一段的平均墨浓度（高 = 这一段里有反复描出来的图形）：`);
const buckets = new Map();
for (const r of rows) {
  const b = Math.floor(r.tSec / 10) * 10;
  if (!buckets.has(b)) buckets.set(b, []);
  buckets.get(b).push(r.hitPerLit);
}
const line = [];
for (const [b, a] of [...buckets.entries()].sort((x, y) => x[0] - y[0])) {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  line.push(`${b}s:${m.toFixed(1)}`);
}
console.log('  ' + line.join('  '));
