// 最小复现：核对 scanfig 里的「平均|采样|」为什么会出现 >1 的数（量纲自检）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = path.join(root, '.case-tmp', 'scope', 'tmp', 'primer-96k.raw');
const SR = 96000;
const WIN = 20;
const buf = fs.readFileSync(RAW);
const frames = Math.floor(buf.length / 4);

for (const tSec of [4, 5, 6, 7, 181]) {
  const i0 = Math.round(tSec * SR);
  const n = Math.round(WIN * SR / 1000);
  let maxAbs = 0, ca = 0, sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const o = (i0 + i) * 4;
    const cx = buf.readInt16LE(o) / 32768;
    const cy = buf.readInt16LE(o + 2) / 32768;
    const ax = cx < 0 ? -cx : cx, ay = cy < 0 ? -cy : cy;
    if (ax > maxAbs) maxAbs = ax;
    if (ay > maxAbs) maxAbs = ay;
    ca += (ax + ay) * 0.5;
    sx += cx; sy += cy;
  }
  console.log(`t=${tSec} n=${n} 平均|采样|=${(ca / n).toFixed(6)} 峰值=${maxAbs.toFixed(6)} 均值x=${(sx / n).toFixed(6)} 均值y=${(sy / n).toFixed(6)} 帧数=${frames}`);
}
