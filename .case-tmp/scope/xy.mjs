// 挑段落用：从远端音频里截几个候选窗口，画成 X/Y 示波器散点图拼成一张 PNG。
// 示波器音乐里 X=左声道、Y=右声道，所以「这段画的是什么图形」一眼就能看出来。
// 用法：node .case-tmp/scope/xy.mjs <out.png> <url> <start:dur,start:dur,...>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);

const OUT = process.argv[2] || path.join(root, '.case-tmp', 'scope', 'xy.png');
const URL = process.argv[3];
const WINDOWS = (process.argv[4] || '60:20').split(',').map((s) => s.split(':').map(Number));
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';
const SR = Number(process.env.XY_SR || 44100);
const PANEL = 420;
const tmpDir = path.join(root, '.case-tmp', 'scope', 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function fetchWav(startSec, durSec, out) {
  execFileSync(FFMPEG, [
    '-hide_banner', '-loglevel', 'error',
    '-ss', String(startSec), '-t', String(durSec),
    '-i', URL, '-ac', '2', '-ar', String(SR), '-c:a', 'pcm_s16le', '-y', out,
  ], { stdio: 'inherit' });
}

// 极简 WAV 解析：找 fmt/data 两个块，读成左右声道 Float32
function readWav(file) {
  const b = fs.readFileSync(file);
  let pos = 12, fmt = null, dataOff = 0, dataLen = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(pos + 10), rate: b.readUInt32LE(pos + 12), bits: b.readUInt16LE(pos + 22) };
    else if (id === 'data') { dataOff = pos + 8; dataLen = size; break; }
    pos += 8 + size + (size % 2);
  }
  if (!fmt || fmt.bits !== 16) throw new Error('只支持 16 位 PCM WAV');
  const frames = Math.floor(dataLen / (2 * fmt.channels));
  const L = new Float32Array(frames), R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    L[i] = b.readInt16LE(dataOff + i * 2 * fmt.channels) / 32768;
    R[i] = b.readInt16LE(dataOff + i * 2 * fmt.channels + 2) / 32768;
  }
  return { L, R, frames };
}

// 磷光绿：亮度累加成辉光（和最终工程一个色系）
function paint(win, label) {
  const buf = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) {
    buf[i * 4] = 4; buf[i * 4 + 1] = 10; buf[i * 4 + 2] = 6; buf[i * 4 + 3] = 255;
  }
  const acc = new Float32Array(PANEL * PANEL);
  const C = PANEL / 2, R_ = PANEL * 0.46;
  const { L, R } = win;
  for (let i = 0; i < L.length; i++) {
    const x = Math.round(C + L[i] * R_);
    const y = Math.round(C - R[i] * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    acc[y * PANEL + x] += 1;
  }
  let max = 1;
  for (let i = 0; i < acc.length; i++) if (acc[i] > max) max = acc[i];
  for (let i = 0; i < acc.length; i++) {
    if (acc[i] <= 0) continue;
    const g = Math.min(1, Math.pow(acc[i] / max, 0.35));
    buf[i * 4] = Math.min(255, 20 + 120 * g);
    buf[i * 4 + 1] = Math.min(255, 60 + 195 * g);
    buf[i * 4 + 2] = Math.min(255, 30 + 110 * g);
  }
  // 左下角画一条与该窗口对应的「序号」刻度，避免拼图后认错行
  for (let k = 0; k <= label; k++) {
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
WINDOWS.forEach(([start, dur], idx) => {
  const wav = path.join(tmpDir, `w${idx}.wav`);
  const t0 = Date.now();
  fetchWav(start, dur, wav);
  const win = readWav(wav);
  console.log(`#${idx}  ${start}s +${dur}s  ${win.frames} 帧  取用时 ${Date.now() - t0}ms`);
  panels.push(paint(win, idx));
  fs.unlinkSync(wav);
});

const COLS = Math.max(1, Math.min(Number(process.env.XY_COLS || 4), panels.length));
const ROWS = Math.ceil(panels.length / COLS);
const W = PANEL * COLS, H = PANEL * ROWS;
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, i) => {
  const ox = (i % COLS) * PANEL, oy = Math.floor(i / COLS) * PANEL;
  for (let y = 0; y < PANEL; y++) {
    out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), ((oy + y) * W + ox) * 4);
  }
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log('写出:', OUT, `${W}×${H}`);
