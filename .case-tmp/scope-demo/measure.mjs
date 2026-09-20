// 素材体检：从节选 WAV 里量出画图要用的几个数（峰值、笔速、竖线时刻、蝴蝶结时刻）。
// 用法：node .case-tmp/scope-demo/measure.mjs [wav路径]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { parseWav, wavSample } = await import(src('objects/wav-pcm.js'));

const WAV = process.argv[2] || path.join(root, '.case-tmp', 'scope-demo', 'sections', 'excerpt-55s-192k.wav');
const bytes = new Uint8Array(fs.readFileSync(WAV));
const w = parseWav(bytes);
const { rate, channels, frames } = w;
console.log(`素材 ${path.basename(WAV)}: ${channels}ch ${rate}Hz ${(frames / rate).toFixed(3)}s ${(bytes.length / 1048576).toFixed(1)}MB`);

const at = (ms, ch) => wavSample(w, bytes, Math.floor((ms / 1000) * rate), ch);

// 每秒的逐声道峰值（挑演示时刻用）
const perSec = [];
for (let s = 0; s < Math.floor(frames / rate); s++) {
  let pL = 0, pR = 0;
  for (let i = 0; i < rate; i++) {
    const L = Math.abs(at(s * 1000 + (i / rate) * 1000, 0));
    const R = Math.abs(at(s * 1000 + (i / rate) * 1000, 1));
    if (L > pL) pL = L;
    if (R > pR) pR = R;
  }
  perSec.push({ s, pL, pR });
}
console.log('\n每秒峰值（L=左=X 轴，R=右=Y 轴）：');
for (const r of perSec) {
  console.log(`  ${String(r.s).padStart(2)}s  L ${r.pL.toFixed(4)}  R ${r.pR.toFixed(4)}  ${r.pL / Math.max(r.pR, 1e-9) < 0.25 ? '← 竖线（几乎只有 Y）' : ''}${r.pR / Math.max(r.pL, 1e-9) < 0.25 ? '← 横线（几乎只有 X）' : ''}`);
}

// 逐声道峰值（各自单独看）
let pkL = 0, pkR = 0, pkT = 0, pkBoth = 0;
for (const r of perSec) { if (r.pL > pkL) pkL = r.pL; if (r.pR > pkR) pkR = r.pR; }
// 联合峰值（同一时刻两声道模长最大）与整体逐声道峰值
for (let ms = 0; ms < (frames / rate) * 1000; ms += 0.05) {
  const L = Math.abs(at(ms, 0)), R = Math.abs(at(ms, 1));
  const m = Math.sqrt(L * L + R * R);
  if (m > pkBoth) { pkBoth = m; pkT = ms; }
}
console.log(`\n逐声道峰值：L ${pkL.toFixed(4)}  R ${pkR.toFixed(4)}`);
console.log(`两声道合成模长峰值 ${pkBoth.toFixed(4)} @ ${(pkT / 1000).toFixed(3)}s（定 gain 用这个上屏半径最大）`);

// 笔速：stp 毫秒一段，一段的位移有多大（决定段长/分辨率够不够）
const speedAt = (ms, stpMs) => {
  const L0 = at(ms, 0), R0 = at(ms, 1);
  const L1 = at(ms + stpMs, 0), R1 = at(ms + stpMs, 1);
  return Math.hypot(L1 - L0, R1 - R0);
};
console.log('\n每段位移（采样单位；×gain×PPU 就是屏幕像素）：');
for (const stp of [0.026, 0.052, 0.104]) {
  const rows = [];
  for (const [name, from, to] of [['2s 竖线', 1500, 2500], ['20s 蝴蝶结', 19500, 20500], ['40s', 39500, 40500]]) {
    const v = [];
    for (let ms = from; ms < to; ms += 4) v.push(speedAt(ms, stp));
    v.sort((a, b) => a - b);
    const q = (p) => v[Math.min(v.length - 1, Math.floor(v.length * p))];
    // gain=8、PPU=133 时，一段在屏上的长度（像素）：位移 ×gain×PPU
    rows.push(`${name}: 中位 ${(q(0.5) * 8 * 133).toFixed(2)}px p90 ${(q(0.9) * 8 * 133).toFixed(2)}px 最大 ${(q(1) * 8 * 133).toFixed(2)}px`);
  }
  console.log(`  stp=${stp}ms → ${rows.join(' | ')}`);
}

// 蝶形时刻的 X/Y 主频（用零穿越数粗估），确认 2:1 那段
const zc = (from, to, ch) => {
  let n = 0;
  for (let ms = from; ms < to; ms += 0.02) {
    const a = at(ms, ch), b = at(ms + 0.02, ch);
    if (a <= 0 && b > 0) n++;
  }
  return n / ((to - from) / 1000);
};
console.log(`\n主频（零穿越粗估）：20~20.2s  X ${zc(20000, 20200, 0).toFixed(0)}Hz  Y ${zc(20000, 20200, 1).toFixed(0)}Hz`);
console.log(`                  2~2.2s    X ${zc(2000, 2200, 0).toFixed(0)}Hz  Y ${zc(2000, 2200, 1).toFixed(0)}Hz`);
