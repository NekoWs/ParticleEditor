// 窗口长度判别：同一时刻取不同窗口长度的原始波形，画 X/Y 散点，并给出**定量**指标。
//
// 为什么不能只看图：图 A「粗带 + 斜条纹」和图 B「细线」的差别，本质是
// 「同一段音频被画了几遍、每遍的位置/缩放差多少」。所以指标要直接量这个：
//
//   hitPerLit   每个亮像素平均命中几次 = 总命中数 / 亮像素数。
//               一段音频如果被完整、不重影地画一遍，命中数≈采样数、亮像素数≈周长，
//               这个值就等于「线上平均一点叠了几笔」。线被抹开 → 亮像素数暴涨 → 这个值暴跌。
//               干净细线通常 ≥8，抹成粗带会掉到 1~3。
//   lit         亮像素数（图形的「占地」），配合下面的 bbox 看图形多大。
//   bbox        亮像素包围盒（像素），看图形占画面的比例。
//   pMax/p99    命中数的最大 / 99 分位：中心交叉处该亮，但整条带子都亮就是糊了。
//
// 用法：node .case-tmp/scope/winmeas.mjs <t秒> [窗口列表,逗号分隔] [--src=路径] [--sr=N]
// 默认窗口 5,10,20,40,80ms；默认采样率 192k（原盘采样率，不做重采样）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const T_SEC = Number(positional[0] ?? 2);
const WINDOWS = (positional[1] || '5,10,20,40,80').split(',').map(Number);
const SR = Number((args.find((a) => a.startsWith('--sr=')) || '').slice(5)) || 192000;
const SRC = (args.find((a) => a.startsWith('--src=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', 'primer.flac');
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', `winscan-${T_SEC}s.png`);
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';
const PANEL = 420;
const tmpDir = path.join(root, '.case-tmp', 'scope', 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

// 一次把「最大窗口 + 余量」拉到本地，窗口扫描在内存里做，避免反复调 ffmpeg
const spanMs = Math.max(...WINDOWS) + 5;
const wav = path.join(tmpDir, `wm${T_SEC}.wav`);
execFileSync(FFMPEG, [
  '-hide_banner', '-loglevel', 'error', '-ss', String(T_SEC), '-t', String(spanMs / 1000),
  '-i', SRC, '-ac', '2', '-ar', String(SR), '-c:a', 'pcm_s16le', '-y', wav,
], { stdio: 'inherit' });

// 极简 WAV 解析：只认 fmt/data 两块、16 位 PCM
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
  return { L, R, frames, rate: fmt.rate };
}

// 一段窗口的统计 + 出图数据。窗口从起点偏移 offsetMs 处开始（默认 0 = 该时刻本身）。
function measure(audio, winMs, offsetMs = 0) {
  const { L, R, rate } = audio;
  const i0 = Math.round(offsetMs * rate / 1000);
  const n = Math.round(winMs * rate / 1000);
  const acc = new Float32Array(PANEL * PANEL);
  let maxAbs = 0;
  for (let i = i0; i < i0 + n && i < L.length; i++) {
    const ax = Math.abs(L[i]); if (ax > maxAbs) maxAbs = ax;
    const ay = Math.abs(R[i]); if (ay > maxAbs) maxAbs = ay;
  }
  // 显示量程：按窗口内峰值归一化到 0.9 半幅（真示波器也是按幅度标定的固定格）
  const scale = maxAbs > 1e-6 ? 0.9 / maxAbs : 1;
  const C = PANEL / 2, R_ = PANEL * 0.46;
  const xs = [], ys = [];
  for (let i = i0; i < i0 + n && i < L.length; i++) {
    const x = Math.round(C + L[i] * scale * R_);
    const y = Math.round(C - R[i] * scale * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    acc[y * PANEL + x] += 1;
    xs.push(x); ys.push(y);
  }
  let lit = 0, total = 0, pMax = 0;
  const hist = [];
  for (let i = 0; i < acc.length; i++) {
    const v = acc[i];
    if (v <= 0) continue;
    lit++; total += v; hist.push(v);
    if (v > pMax) pMax = v;
  }
  hist.sort((a, b) => a - b);
  // 命中次数的中位数：一半亮像素的命中数不到它，用来看「墨摊得有多薄」
  const med = hist.length ? hist[hist.length >> 1] : 0;
  let minX = PANEL, maxX = -1, minY = PANEL, maxY = -1;
  for (let y = 0; y < PANEL; y++) {
    for (let x = 0; x < PANEL; x++) {
      if (acc[y * PANEL + x] > 0) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  return {
    winMs, maxAbs, scale, lit, total, pMax, med,
    hitPerLit: lit ? total / lit : 0,
    bw: maxX >= minX ? maxX - minX + 1 : 0,
    bh: maxY >= minY ? maxY - minY + 1 : 0,
    samples: n, acc, xs, ys,
  };
}

// 磷光绿上色：命中数开方压缩，避免个别堆积点过曝
function paintPanel(m, label) {
  const buf = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) {
    buf[i * 4] = 4; buf[i * 4 + 1] = 10; buf[i * 4 + 2] = 6; buf[i * 4 + 3] = 255;
  }
  const norm = Math.max(1, m.pMax);
  for (let i = 0; i < m.acc.length; i++) {
    const v = m.acc[i];
    if (v <= 0) continue;
    const g = Math.min(1, Math.pow(v / norm, 0.35));
    buf[i * 4] = Math.min(255, 20 + 120 * g);
    buf[i * 4 + 1] = Math.min(255, 60 + 195 * g);
    buf[i * 4 + 2] = Math.min(255, 30 + 110 * g);
  }
  // 左下角刻度：窗口列表里的序号（1 起）
  for (let k = 0; k < label; k++) {
    for (let y = PANEL - 14; y < PANEL - 4; y++) {
      const x = 8 + k * 12;
      if (x >= PANEL - 8) break;
      const i = (y * PANEL + x) * 4;
      buf[i] = 120; buf[i + 1] = 255; buf[i + 2] = 150;
    }
  }
  return buf;
}

const audio = readWav(wav);
const rows = WINDOWS.map((w) => {
  const m = measure(audio, w);
  console.log(
    `窗口 ${String(w).padStart(4)}ms  ${String(m.samples).padStart(6)} 采样 | ` +
    `命中/亮像素 ${m.hitPerLit.toFixed(2).padStart(6)}  亮像素 ${String(m.lit).padStart(6)}  ` +
    `中位命中 ${String(m.med).padStart(4)}  峰值 ${String(m.pMax).padStart(4)}  ` +
    `包围盒 ${m.bw}×${m.bh}px  峰值幅度 ${m.maxAbs.toFixed(3)}`
  );
  return m;
});

const COLS = Math.min(3, rows.length);
const ROWS = Math.ceil(rows.length / COLS);
const W = PANEL * COLS, H = PANEL * ROWS;
const out = new Uint8Array(W * H * 4).fill(255);
rows.forEach((m, i) => {
  const p = paintPanel(m, i + 1);
  const ox = (i % COLS) * PANEL, oy = Math.floor(i / COLS) * PANEL;
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), ((oy + y) * W + ox) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`t=${T_SEC}s 采样率 ${SR}Hz → ${OUT}（面板顺序：${WINDOWS.map((w, i) => `${i + 1}=${w}ms`).join(' ')}）`);
fs.unlinkSync(wav);
