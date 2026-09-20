// 只看底部波形（fx1）：解码 PCM → 跑那一个函数对象 → 把波形区域栅格化成 PNG。
// 比 preview.mjs 快得多（不跑 fx0/fx2/fx3），调波形形状时用它迭代。
// 用法：node .case-tmp/wave.mjs <out.png> [ms...]   （默认几个时间点纵向拼成一条）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const { setAssetPcm } = await import(src('objects/audio-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { encodePNG } = await import(src('export/png.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const OUT = process.argv[2] || path.join(root, '.case-tmp', 'wave.png');
const TIMES = (process.argv[3] || '58000,90000,150000,205000').split(',').map(Number);
const PANEL_W = 900, PANEL_H = 200, PPU = 88;     // 每世界单位像素
const CENTER_Y = -1.85;                            // 波形基线（世界 y）

const doc = JSON.parse(fs.readFileSync(path.join(root, 'cases', '音频调用解析案例.pdraw'), 'utf8'));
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
const raw = Buffer.from(doc.audioData[a0.name], 'base64');
const tDec = Date.now();
const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const channels = [];
for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
setAssetPcm(a0.id, channels, buf.sampleRate, buf);
console.log('解码:', buf.length, '帧 @', buf.sampleRate, 'Hz', buf.numberOfChannels, '声道，用时', Date.now() - tDec, 'ms');

const def = process.env.WAVE_FROM_PDRAW === '1'
  ? (() => {
    // 直接从工程文件里取定义：验证的是「工程里真正存着的那份脚本」，而不是 fx.mjs
    const f = (doc.f || []).find((x) => x.id === 'fx1');
    return { ...f, vars: Object.fromEntries(Object.entries(f.vars || {}).map(([k, v]) => [k, v.b])) };
  })()
  : FX.find((f) => f.id === 'fx1');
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
console.log('粒子数:', particles.length);

function sampleAt(targetMs) {
  const dt = 16.7;
  let t = Math.max(0, targetMs - 300);   // 这版脚本没有历史状态，短预热就够
  env.t = t; env.delta = dt;
  runProcessFrame(program, objState, env);
  while (t < targetMs) {
    t = Math.min(targetMs, t + dt);
    env.t = t; env.delta = dt;
    runProcessFrame(program, objState, env);
  }
  return particles.map((p) => ({ pos: p.pos, color: p.color, scale: p.scale, glow: p.glow }));
}

function paint(ps) {
  const b = new Uint8Array(PANEL_W * PANEL_H * 4);
  for (let i = 0; i < PANEL_W * PANEL_H; i++) {
    b[i * 4] = 0x0d; b[i * 4 + 1] = 0x10; b[i * 4 + 2] = 0x14; b[i * 4 + 3] = 255;
  }
  const CX = PANEL_W / 2, CY = PANEL_H / 2;
  const blend = (x, y, r, g, bl, a) => {
    if (x < 0 || y < 0 || x >= PANEL_W || y >= PANEL_H) return;
    const i = (y * PANEL_W + x) * 4;
    b[i] = Math.min(255, b[i] + r * a * 255);
    b[i + 1] = Math.min(255, b[i + 1] + g * a * 255);
    b[i + 2] = Math.min(255, b[i + 2] + bl * a * 255);
  };
  for (const p of ps) {
    const half = Math.max(1, Math.round(p.scale * 0.2 * PPU / 2));
    const boost = p.glow ? 1.3 : 1;
    const [r, g, bl, a] = p.color;
    const x0 = Math.round(CX + p.pos[0] * PPU) - half;
    const y0 = Math.round(CY - (p.pos[1] - CENTER_Y) * PPU) - half;
    for (let dy = 0; dy <= half * 2; dy++) for (let dx = 0; dx <= half * 2; dx++) blend(x0 + dx, y0 + dy, r * boost, g * boost, bl * boost, a);
  }
  return b;
}

const panels = TIMES.map((t) => paint(sampleAt(t)));
const H = PANEL_H * panels.length;
const out = new Uint8Array(PANEL_W * H * 4);
out.fill(255);
panels.forEach((p, i) => out.set(p, i * PANEL_W * PANEL_H * 4));
fs.writeFileSync(OUT, encodePNG(out, PANEL_W, H));
console.log('时间点:', TIMES.join(', '), '→', OUT);
// node-web-audio-api 的音频线程会让事件循环一直活着：不显式退出就是「跑完了但不结束」
process.exit(0);
