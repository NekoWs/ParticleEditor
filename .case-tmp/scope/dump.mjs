// 诊断：把 fx1 在某一时刻的迹线段摊开看（长度/亮度/角度分布 + 最长的几段）。
// 用法：node .case-tmp/scope/dump.mjs [timeMs] [topN]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const { setAssetWavPcm } = await import(src('objects/audio-pcm.js'));
const { parseWav } = await import(src('objects/wav-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);

const T = Number(process.argv[2] || 276000);
const TOPN = Number(process.argv[3] || 12);
const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const unpacked = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = unpacked.doc.audios[0];
const wavBytes = unpacked.audio.get(a0.id);
const wav = parseWav(wavBytes);
setAssetWavPcm(a0.id, wavBytes, wav);
const asset = {
  id: a0.id, name: a0.name, fmt: a0.fmt, st: a0.st || 0, durMs: a0.durMs, hopCount: a0.hopCount,
  bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null, channels: wav.channels,
};

const def = FX.find((f) => f.id === 'fx1');
const program = parseProgram(def.source);
const objState = createObjectState(def.seed | 0);
const particles = [];
const vars = {};
for (const [k, v] of Object.entries(def.vars)) vars[k] = (v && typeof v === 'object') ? v.b : v;
const spawn = (config) => {
  const w = {
    pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1,
    rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: particles.length,
    cf: Object.create(null), alive: true, _spawnMs: 0, kill() { this.alive = false; },
  };
  if (config != null) applySpawnConfig(w, config, { allowCustom: true });
  particles.push(w);
  return w;
};
const env = { t: 0, st: 0, duration: 0, maxMs: 0, delta: 6.25, vars, particles, spawn, get: () => audioValue(asset, env.t, false, 1), fastMath: false, print: () => {} };
runTopLevel(program, objState, env);
runSetup(program, objState, env);
process.stderr.write('setup ok\n');
let steps = 0;
for (let t = Math.max(0, T - 300); t <= T; t = Math.min(T, t + 6.25)) {
  env.t = t; runProcessFrame(program, objState, env);
  if (++steps > 200) { process.stderr.write('warmup 步数异常\n'); break; }
}
process.stderr.write('warmup ok\n');
env.t = T; runProcessFrame(program, objState, env);
process.stderr.write('frame ok\n');

const G = (n) => objState.globals.get(n);
console.log(`t=${T}  segs=${vars.segs}  stp=${G('stp').toFixed(4)}ms  win≈${(G('stp') * vars.segs).toFixed(1)}ms  g=${G('g').toFixed(3)}  wn=${G('wn')}  dim=${G('dim').toFixed(3)}`);
const segs = vars.segs;
const rows = [];
for (let k = 0; k < segs; k++) {
  const p = particles[k];
  const len = (p.scale && p.scale[0] ? Math.abs(p.scale[0]) : 0) * 0.2;
  const wid = (p.scale && p.scale[1] ? Math.abs(p.scale[1]) : 0) * 0.2;
  rows.push({ k, len, wid, ang: p.rotation ? p.rotation[2] : 0, a: p.color[3], px: p.pos[0], py: p.pos[1] });
}
const live = rows.filter((r) => r.len > 0);
live.sort((a, b) => b.len - a.len);
const lens = live.map((r) => r.len).sort((a, b) => a - b);
console.log(`有尺寸的段 ${live.length}/${segs}；段长（世界）中位 ${lens[lens.length >> 1].toFixed(4)} 中位偏上 ${lens[Math.floor(lens.length * 0.9)].toFixed(4)} 最大 ${lens[lens.length - 1].toFixed(4)}`);
console.log(`段长（像素 @PPU=133）中位 ${(lens[lens.length >> 1] * 133).toFixed(2)} 最大 ${(lens[lens.length - 1] * 133).toFixed(2)}`);
console.log(`线宽（世界）唯一值: ${[...new Set(rows.map((r) => r.wid.toFixed(5)))].slice(0, 4).join(', ')}`);
const bright = live.map((r) => r.a).sort((a, b) => a - b);
console.log(`段亮度 中位 ${bright[bright.length >> 1].toFixed(3)} 最小 ${bright[0].toFixed(3)} 最大 ${bright[bright.length - 1].toFixed(3)}`);
console.log(`最长的 ${TOPN} 段：`);
for (const r of live.slice(0, TOPN)) {
  console.log(`  k=${r.k} 世界长 ${r.len.toFixed(4)}（${(r.len * 133).toFixed(1)}px） 宽 ${r.wid.toFixed(4)} 角 ${r.ang.toFixed(1)}° 亮度 ${r.a.toFixed(3)} 位置 (${r.px.toFixed(2)}, ${r.py.toFixed(2)})`);
}
// 相邻段的方向变化（大的说明折返/跳跃）
let turn = 0, big = 0;
for (let i = 1; i < live.length; i++) {
  let d = Math.abs(live[i].ang - live[i - 1].ang);
  if (d > 180) d = 360 - d;
  if (d > 90) big++;
  if (d > turn) turn = d;
}
console.log(`段间夹角 >90° 的段数 ${big}/${live.length}，最大 ${turn.toFixed(1)}°`);
