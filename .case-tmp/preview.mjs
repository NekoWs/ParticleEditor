// 离线预览：用编辑器的脚本运行时算粒子，再自己栅格化成 PNG（和视口一样画方块）。
// 音频特征直接读已烘焙的 .pdraw，所以调效果时不必重新解码音频。
// 用法：node .case-tmp/preview.mjs <out.png> [t1,t2,t3,t4]
//noinspection DuplicatedCode
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import process from 'node:process';
//noinspection DuplicatedCode
import { pathToFileURL, fileURLToPath } from 'node:url';
//noinspection NpmUsedModulesInstalled
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;

// 采样级 API（a.sampleAt/a.peakAt）读运行期 PCM：预览这里也照编辑器的做法解码一份
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const { setAssetPcm } = await import(src('objects/audio-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { encodePNG } = await import(src('export/png.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const OUT = process.argv[2] || path.join(root, '.case-tmp', 'preview.png');
const TIMES = (process.argv[3] || '58000,90000,150000,205000').split(',').map(Number);
const FILE = path.join(root, 'cases', '音频调用解析案例.pdraw');
const PANEL = 460;          // 每个时间点的画幅
const PPU = 44;             // 每世界单位像素（画幅 460 覆盖 ±5.2 格）
const CENTER_Y = 0.4;

const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
//noinspection DuplicatedCode
const b64ToU8 = (b64) => (b64 ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0));
const b64ToU16 = (b64) => {
  const b = b64ToU8(b64);
  const out = new Uint16Array(Math.floor(b.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = b[i * 2] | (b[i * 2 + 1] << 8);
  return out;
};
const a0 = doc.audios[0];
const asset = {
  id: a0.id, name: a0.name, fmt: a0.fmt, st: 0, durMs: a0.durMs, hopCount: a0.hopCount,
  bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
  rms: b64ToU16(a0.rms), peak: b64ToU16(a0.peak), centroid: b64ToU16(a0.centroid),
  onset: b64ToU8(a0.onset), rolloff: b64ToU8(a0.rolloff), bands: b64ToU8(a0.bands),
};
// 解码工程里的原始音频字节 → 逐声道 PCM → 注册给脚本（与编辑器播放时的做法一致，不降混）
if (doc.audioData && doc.audioData[a0.name]) {
  const raw = Buffer.from(doc.audioData[a0.name], 'base64');
  const ac = new AudioContext();
  const buf = await ac.decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
  setAssetPcm(a0.id, channels, buf.sampleRate, buf);
  console.log('PCM 就绪:', buf.length, '采样 @', buf.sampleRate, 'Hz，', buf.numberOfChannels, '声道');
}

function makeFx(def) {
  //noinspection DuplicatedCode
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  let serial = 0;
  const spawn = (config) => {
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1,
      rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: serial++,
      cf: Object.create(null), alive: true, _spawnMs: 0, kill() { this.alive = false; },
    };
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    particles.push(w);
    return w;
  };
  const env = {
    t: 0, st: 0, duration: 0, maxMs: 0, delta: 0, vars, particles, spawn,
    get: () => audioValue(asset, env.t, true), fastMath: false, print: () => {},
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles };
}

// 预热时长：脚本里最长的状态是波形历史（slots 帧 ≈ 0.8s），缓动最慢 0.4s，
// 所以只跑目标时刻前 2.5 秒就能进入稳态 —— 不必从 0 回放整首歌（那是上亿次解释执行，慢到分钟级）。
const WARMUP_MS = 2500;

function sampleAt(targetMs) {
  const all = [];
  for (const def of FX) {
    const r = makeFx(def);
    const dt = 16.7;
    let t = Math.max(0, targetMs - WARMUP_MS);
    // 预热阶段先把时间基准对齐到起始点（脚本首帧会直接到位）
    r.env.t = t;
    r.env.delta = dt;
    if (r.program.process) runProcessFrame(r.program, r.objState, r.env);
    while (t < targetMs) {
      t = Math.min(targetMs, t + dt);
      r.env.t = t;
      r.env.delta = dt;
      if (r.program.process) runProcessFrame(r.program, r.objState, r.env);
    }
    for (const p of r.particles) all.push({ pos: p.pos, color: p.color, scale: p.scale, glow: p.glow });
  }
  return all;
}

// —— 栅格化（加法混色，贴近视口里 glow 的观感）——
function paint(particles) {
  const buf = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) {
    buf[i * 4] = 0x0d; buf[i * 4 + 1] = 0x10; buf[i * 4 + 2] = 0x14; buf[i * 4 + 3] = 255;
  }
  const CX = PANEL / 2, CY = PANEL / 2;
  const blend = (x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) return;
    const i = (y * PANEL + x) * 4;
    buf[i] = Math.min(255, buf[i] + r * a * 255);
    buf[i + 1] = Math.min(255, buf[i + 1] + g * a * 255);
    buf[i + 2] = Math.min(255, buf[i + 2] + b * a * 255);
  };
  for (const p of particles) {
    //noinspection DuplicatedCode
    const half = Math.max(1, Math.round(p.scale * 0.2 * PPU / 2));
    const boost = p.glow ? 1.3 : 1;
    const [r, g, b, a] = p.color;
    const x0 = Math.round(CX + p.pos[0] * PPU) - half;
    const y0 = Math.round(CY - (p.pos[1] - CENTER_Y) * PPU) - half;
    for (let dy = 0; dy <= half * 2; dy++) {
      for (let dx = 0; dx <= half * 2; dx++) blend(x0 + dx, y0 + dy, r * boost, g * boost, b * boost, a);
    }
  }
  return buf;
}

const panels = TIMES.map((t) => ({ t, buf: paint(sampleAt(t)) }));
console.log('时间点:', TIMES.join(', '));

// 2×2 拼图
const W = PANEL * 2, H = PANEL * 2;
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, idx) => {
  const ox = (idx % 2) * PANEL, oy = Math.floor(idx / 2) * PANEL;
  for (let y = 0; y < PANEL; y++) {
    for (let x = 0; x < PANEL; x++) {
      const s = (y * PANEL + x) * 4, d = ((oy + y) * W + ox + x) * 4;
      out[d] = p.buf[s]; out[d + 1] = p.buf[s + 1]; out[d + 2] = p.buf[s + 2]; out[d + 3] = 255;
    }
  }
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log('写出:', OUT);
// node-web-audio-api 的音频线程会让事件循环一直活着：不显式退出就是「跑完了但不结束」
process.exit(0);
