// 采样率 × 窗口长度的判别表。
//
// 动机：一帧画多少个采样点 = 采样率 × 窗口长度。示波器那种「一条细线」的像是由
// **屏幕上多少个采样点抢同一段像素**决定的：采样点太多 → 相邻采样在屏幕上乱跳 →
// 磷光覆盖成一片，看起来就是「一团很密的曲线」。所以要把两个旋钮分开量：
//   ① 窗口长度：短 → 只画最近一小段（图形可能不完整）
//   ② 采样率：低 → 同一段里点少（图形的几何不变，只是折线更粗）
//
// 指标同 hunt.mjs：hitPerLit（每亮像素命中几次）与 bbox（图形占地）。
//
// 用法：node .case-tmp/scope/rate-sweep.mjs <时刻秒> [--wins=5,10,20] [--rates=8000,11025,22050,44100,96000,192000]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const T = Number(positional[0] ?? 5);
const WINS = ((args.find((a) => a.startsWith('--wins=')) || '').slice(7) || '5,10,20,40').split(',').map(Number);
const RATES = ((args.find((a) => a.startsWith('--rates=')) || '').slice(8) || '8000,11025,22050,44100,96000,192000').split(',').map(Number);
const SRC = (args.find((a) => a.startsWith('--src=')) || '').slice(6) || path.join(root, '.case-tmp', 'scope', 'primer.flac');
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';
const PANEL = 300;
const tmpDir = path.join(root, '.case-tmp', 'scope', 'tmp');

// 每个采样率截一次（重采样由 ffmpeg 的高质量重采样器做，和播放端解码路径无关，
// 这里只是要「同一段音频在不同点密度下的几何」）
function grab(rate, durMs) {
  const wav = path.join(tmpDir, `rs-${rate}.wav`);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error',
    '-ss', String(T), '-t', String(durMs / 1000), '-i', SRC,
    '-ac', '2', '-ar', String(rate), '-c:a', 'pcm_s16le', '-y', wav], { stdio: 'inherit' });
  const b = fs.readFileSync(wav);
  fs.unlinkSync(wav);
  let pos = 12, dataOff = 0, dataLen = 0, ch = 2;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') ch = b.readUInt16LE(pos + 10);
    else if (id === 'data') { dataOff = pos + 8; dataLen = size; break; }
    pos += 8 + size + (size % 2);
  }
  const frames = Math.floor(dataLen / (2 * ch));
  const L = new Float32Array(frames), R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    L[i] = b.readInt16LE(dataOff + i * 2 * ch) / 32768;
    R[i] = b.readInt16LE(dataOff + i * 2 * ch + 2) / 32768;
  }
  return { L, R, frames };
}

function analyze(L, R, rate, winMs) {
  const n = Math.min(Math.round(winMs * rate / 1000), L.length);
  const acc = new Uint16Array(PANEL * PANEL);
  let maxAbs = 0, sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const ax = Math.abs(L[i]), ay = Math.abs(R[i]);
    if (ax > maxAbs) maxAbs = ax;
    if (ay > maxAbs) maxAbs = ay;
    sx += L[i]; sy += R[i];
  }
  if (maxAbs < 1e-5) return { n, lit: 0, hitPerLit: 0, bw: 0, bh: 0, maxAbs, samples: n };
  const ox = sx / n, oy = sy / n, scale = 0.9 / maxAbs, C = PANEL / 2, R_ = PANEL * 0.46;
  for (let i = 0; i < n; i++) {
    const x = Math.round(C + (L[i] - ox) * scale * R_);
    const y = Math.round(C - (R[i] - oy) * scale * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    const k = y * PANEL + x;
    if (acc[k] < 65000) acc[k]++;
  }
  let lit = 0, total = 0, pMax = 0, minX = PANEL, maxX = -1, minY = PANEL, maxY = -1;
  for (let y = 0; y < PANEL; y++) for (let x = 0; x < PANEL; x++) {
    const v = acc[y * PANEL + x];
    if (!v) continue;
    lit++; total += v;
    if (v > pMax) pMax = v;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return {
    samples: n, lit, total, pMax,
    hitPerLit: lit ? total / lit : 0,
    bw: maxX - minX + 1, bh: maxY - minY + 1, maxAbs,
    acc,
  };
}

function paint(m) {
  const buf = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) { buf[i * 4] = 4; buf[i * 4 + 1] = 10; buf[i * 4 + 2] = 6; buf[i * 4 + 3] = 255; }
  if (m.lit) {
    const norm = Math.max(1, m.pMax);
    for (let i = 0; i < m.acc.length; i++) {
      const v = m.acc[i];
      if (!v) continue;
      const g = Math.min(1, Math.pow(v / norm, 0.35));
      buf[i * 4] = Math.min(255, 20 + 120 * g);
      buf[i * 4 + 1] = Math.min(255, 60 + 195 * g);
      buf[i * 4 + 2] = Math.min(255, 30 + 110 * g);
    }
  }
  return buf;
}

const span = Math.max(...WINS) + 2;
const byRate = new Map();
for (const rate of RATES) byRate.set(rate, grab(rate, span));

console.log(`t=${T}s  行 = 采样率，列 = 窗口长度（每格：命中/亮像素  亮像素  bbox  点数）`);
const header = ['采样率'.padEnd(8), ...WINS.map((w) => `${w}ms`.padStart(22))].join('');
console.log(header);
const cells = [];
for (const rate of RATES) {
  const { L, R } = byRate.get(rate);
  const row = [String(rate).padEnd(8)];
  for (const w of WINS) {
    const m = analyze(L, R, rate, w);
    row.push(`${m.hitPerLit.toFixed(2).padStart(6)}/${String(m.lit).padStart(5)} ${String(m.bw).padStart(3)}×${String(m.bh).padStart(3)} ${String(m.samples).padStart(6)}`);
    cells.push({ rate, w, m });
  }
  console.log(row.join('  '));
}

// 出图：行 = 采样率，列 = 窗口
const COLS = WINS.length;
const W = PANEL * COLS, H = PANEL * RATES.length;
const out = new Uint8Array(W * H * 4).fill(255);
cells.forEach((c, i) => {
  const p = paint(c.m);
  const ox = (i % COLS) * PANEL, oy = Math.floor(i / COLS) * PANEL;
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), ((oy + y) * W + ox) * 4);
});
const OUT = path.join(root, '.case-tmp', 'scope', `rate-sweep-${T}s.png`);
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`→ ${OUT}（行从上到下：${RATES.join(',')}；列从左到右：${WINS.join(',')}ms）`);
