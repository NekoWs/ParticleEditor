// 看「笔迹的原始折线」：直接把采样点连成 1px 折线画出来，绕开粒子/线宽/亮度，
// 隔离出「几何本身」长什么样。用来判断毛刺是几何（采样密度/窗口）造成的还是画法造成的。
// 用法：node .case-tmp/scope/jag-raw.mjs [--t=276.2] [--span=85] [--stride=1] [--mag=900]
//        [--cx=..] [--cy=..] [--out=..]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const f = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { parseWav, wavSample } = await import(f('objects/wav-pcm.js'));
const { encodePNG } = await import(f('export/png.js'));
const { unpackProject } = await import(f('project/project-file.js'));

const args = process.argv.slice(2);
const num = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? Number(a.slice(k.length + 3)) : d; };
const TC = num('t', 276.2);
const SPAN = num('span', 85);
const STRIDE = Math.max(1, Math.round(num('stride', 1)));   // 必须是整数：wavSample 只支持整数帧
const MAG = num('mag', 900);
const GAIN = num('gain', 8);
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6) || path.join(root, '.case-tmp', 'scope', 'jag-raw.png');

const PW = 1100, PH = 640;
const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const { doc, audio } = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = doc.audios.find((x) => x.name === 'Primer');
const bytes = audio.get(a0.id);
const wav = parseWav(bytes);
const rate = wav.rate;
const s = (i, ch) => wavSample(wav, bytes, i, ch);

// 取窗口：从 TC-SPAN 到 TC，按 stride 跳
const i1 = Math.floor(TC * 1000 / 1000 * rate);
const i0 = Math.floor((TC * 1000 - SPAN) / 1000 * rate);
const pts = [];
let sx = 0, sy = 0, n = 0;
for (let i = i0; i <= i1; i += STRIDE) {
  const x = s(i, 0), y = s(i, 1);
  pts.push([x, y]); sx += x; sy += y; n++;
}
const mx = sx / n, my = sy / n;                    // 直流（AC 耦合）
// 中心：命令行给了就用，否则用窗口去直流后包围盒的中心
let cx = num('cx', NaN), cy = num('cy', NaN);
if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
  }
  cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
}

const b = new Uint8Array(PW * PH * 4);
for (let i = 0; i < PW * PH; i++) { b[i * 4] = 6; b[i * 4 + 1] = 12; b[i * 4 + 2] = 9; b[i * 4 + 3] = 255; }
const toPx = ([x, y]) => [PW / 2 + (x - mx - cx) * MAG, PH / 2 - (y - my - cy) * MAG];
let drawn = 0;
for (let k = 1; k < pts.length; k++) {
  const [ax, ay] = toPx(pts[k - 1]);
  const [bx, by] = toPx(pts[k]);
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) continue;
  // Bresenham
  let x0 = Math.round(ax), y0 = Math.round(ay);
  const x1 = Math.round(bx), y1 = Math.round(by);
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  if (dx > 4000 || dy > 4000) continue;
  const sxg = x0 < x1 ? 1 : -1, syg = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    if (x0 >= 0 && y0 >= 0 && x0 < PW && y0 < PH) {
      const o = (y0 * PW + x0) * 4;
      b[o] = Math.min(255, b[o] + 40); b[o + 1] = Math.min(255, b[o + 1] + 255); b[o + 2] = Math.min(255, b[o + 2] + 110);
      drawn++;
    }
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sxg; }
    if (e2 < dx) { err += dx; y0 += syg; }
  }
}
fs.writeFileSync(OUT, encodePNG(b, PW, PH));
console.log(`t=${TC}s 窗 ${SPAN}ms stride=${STRIDE}（${pts.length} 点）放大 ${MAG}px/单位`
  + ` 直流(${mx.toFixed(4)}, ${my.toFixed(4)}) → ${OUT}  画了 ${drawn} 像素`);
process.exit(0);
