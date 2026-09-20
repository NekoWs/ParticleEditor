// 联合扫描：一次拉一段音频，在多个时刻 × 多个窗口长度上出 X/Y 散点面板 + 定量指标。
//
// 目的有两个：
//   ① 找「蝴蝶结」时刻（用户在 15~25s 里只给了「差不多位置」，得自己扫出来）；
//   ② 在那一刻比较不同窗口长度，看哪个是「小而细、不抹开」。
//
// 判定「图形够大」用包围盒（bbox），判定「够细」用 hitPerLit（每亮像素平均命中几次）：
// 同一段音频被完整画一遍时这个值高，被抹开/叠很多遍时这个值暴跌。
//
// 用法：node .case-tmp/scope/hunt.mjs <时刻列表秒> [窗口列表ms] [--out=路径] [--sr=N] [--cols=N]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const TIMES = (positional[0] || '16,18,20,22,24').split(',').map(Number);   // 秒
const WINDOWS = (positional[1] || '20').split(',').map(Number);             // ms
const SR = Number((args.find((a) => a.startsWith('--sr=')) || '').slice(5)) || 192000;
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', 'hunt.png');
const SRC = (args.find((a) => a.startsWith('--src=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', 'primer.flac');
const COLS = Number((args.find((a) => a.startsWith('--cols=')) || '').slice(7)) || 5;
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';
const PANEL = 420;
const tmpDir = path.join(root, '.case-tmp', 'scope', 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

// 每个时刻都单独截（-ss 定位快，次数不多），解析出的 PCM 只留在内存里用完就丢
function fetch(tSec, durMs) {
  const wav = path.join(tmpDir, `hunt-${tSec}.wav`);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error',
    '-ss', String(tSec), '-t', String(durMs / 1000),
    '-i', SRC, '-ac', '2', '-ar', String(SR), '-c:a', 'pcm_s16le', '-y', wav], { stdio: 'inherit' });
  const b = fs.readFileSync(wav);
  fs.unlinkSync(wav);
  let pos = 12, fmt = null, dataOff = 0, dataLen = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(pos + 10) };
    else if (id === 'data') { dataOff = pos + 8; dataLen = size; break; }
    pos += 8 + size + (size % 2);
  }
  const frames = Math.floor(dataLen / (2 * fmt.channels));
  const L = new Float32Array(frames), R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    L[i] = b.readInt16LE(dataOff + i * 2 * fmt.channels) / 32768;
    R[i] = b.readInt16LE(dataOff + i * 2 * fmt.channels + 2) / 32768;
  }
  return { L, R, frames };
}

// 归一化散点 → 定量指标 + 累积图。量程按窗口峰值（真示波器是按幅度标定的固定格，
// 这里对每个窗口独立标定，才能公平比较「图形多大」，否则量程差异会混进结论）
function analyze(L, R, winMs) {
  const n = Math.min(Math.round(winMs * SR / 1000), L.length);
  const acc = new Float32Array(PANEL * PANEL);
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const ax = Math.abs(L[i]); if (ax > maxAbs) maxAbs = ax;
    const ay = Math.abs(R[i]); if (ay > maxAbs) maxAbs = ay;
  }
  const scale = maxAbs > 1e-6 ? 0.9 / maxAbs : 1;
  const C = PANEL / 2, R_ = PANEL * 0.46;
  // 直流：先用窗口均值去掉（AC 耦合），图形才居中
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += L[i]; sy += R[i]; }
  const ox = sx / n, oy = sy / n;
  for (let i = 0; i < n; i++) {
    const x = Math.round(C + (L[i] - ox) * scale * R_);
    const y = Math.round(C - (R[i] - oy) * scale * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    acc[y * PANEL + x] += 1;
  }
  let lit = 0, total = 0, pMax = 0;
  const hist = [];
  let minX = PANEL, maxX = -1, minY = PANEL, maxY = -1;
  for (let y = 0; y < PANEL; y++) {
    for (let x = 0; x < PANEL; x++) {
      const v = acc[y * PANEL + x];
      if (v <= 0) continue;
      lit++; total += v; hist.push(v);
      if (v > pMax) pMax = v;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  hist.sort((a, b) => a - b);
  return {
    winMs, n, maxAbs, lit, total, pMax,
    med: hist.length ? hist[hist.length >> 1] : 0,
    hitPerLit: lit ? total / lit : 0,
    bw: maxX >= minX ? maxX - minX + 1 : 0,
    bh: maxY >= minY ? maxY - minY + 1 : 0,
    acc,
  };
}

function paint(m, idx) {
  const buf = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) { buf[i * 4] = 4; buf[i * 4 + 1] = 10; buf[i * 4 + 2] = 6; buf[i * 4 + 3] = 255; }
  const norm = Math.max(1, m.pMax);
  for (let i = 0; i < m.acc.length; i++) {
    const v = m.acc[i];
    if (v <= 0) continue;
    const g = Math.min(1, Math.pow(v / norm, 0.35));
    buf[i * 4] = Math.min(255, 20 + 120 * g);
    buf[i * 4 + 1] = Math.min(255, 60 + 195 * g);
    buf[i * 4 + 2] = Math.min(255, 30 + 110 * g);
  }
  for (let k = 0; k < idx; k++) {
    for (let y = PANEL - 14; y < PANEL - 4; y++) {
      const x = 8 + k * 12;
      if (x >= PANEL - 8) break;
      const i = (y * PANEL + x) * 4;
      buf[i] = 120; buf[i + 1] = 255; buf[i + 2] = 150;
    }
  }
  return buf;
}

const panels = [];
let seq = 0;
for (const t of TIMES) {
  const span = Math.max(...WINDOWS) + 2;
  const { L, R } = fetch(t, span);
  for (const w of WINDOWS) {
    const m = analyze(L, R, w);
    seq++;
    console.log(`t=${String(t).padStart(5)}s 窗口 ${String(w).padStart(4)}ms | 命中/亮像素 ${m.hitPerLit.toFixed(2).padStart(6)}` +
      `  亮像素 ${String(m.lit).padStart(6)}  中位命中 ${String(m.med).padStart(4)}  峰值 ${String(m.pMax).padStart(4)}` +
      `  bbox ${String(m.bw).padStart(3)}×${String(m.bh).padStart(3)}px  幅度 ${m.maxAbs.toFixed(3)}`);
    panels.push(paint(m, seq % 100));
  }
}

const W = PANEL * COLS, H = PANEL * Math.ceil(panels.length / COLS);
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, i) => {
  const ox = (i % COLS) * PANEL, oy = Math.floor(i / COLS) * PANEL;
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), ((oy + y) * W + ox) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`→ ${OUT}  ${W}×${H}  面板顺序：` +
  TIMES.map((t) => WINDOWS.map((w) => `${t}s/${w}ms`).join(' ')).join(' | '));
