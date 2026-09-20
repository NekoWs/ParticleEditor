// 诊断：打印 fx0 半径突变量与 fx1 的 loud/sample/v 统计。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } = await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { audioValueAt } = await import(src('objects/audio-assets.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const doc = JSON.parse(fs.readFileSync(path.join(root, 'cases', '音频调用解析案例.pdraw'), 'utf8'));
const b64ToU8 = (b64) => (b64 ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0));
const b64ToU16 = (b64) => { const b = b64ToU8(b64); const o = new Uint16Array(b.length / 2 | 0); for (let i = 0; i < o.length; i++) o[i] = b[i * 2] | (b[i * 2 + 1] << 8); return o; };
const a0 = doc.audios[0];
const asset = { ...a0, st: 0, rms: b64ToU16(a0.rms), peak: b64ToU16(a0.peak), centroid: b64ToU16(a0.centroid), onset: b64ToU8(a0.onset), rolloff: b64ToU8(a0.rolloff), bands: b64ToU8(a0.bands) };

console.log('直接查表 t=58000: rms=', asset.rms[Math.floor(58000 / (asset.durMs / asset.hopCount))] / 65535,
  '  audioValueAt.rms=', audioValueAt(asset, 58000).rms,
  '  band0=', audioValueAt(asset, 58000).bands[0].toFixed(4));

function run(def, targetMs) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {}; for (const [k, v] of Object.entries(def.vars)) vars[k] = v;
  const spawn = (config) => {
    const w = { pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1, rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: particles.length, cf: Object.create(null), alive: true, _spawnMs: 0, kill() { this.alive = false; } };
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    particles.push(w); return w;
  };
  const env = { t: 0, st: 0, duration: 0, maxMs: 0, delta: 0, vars, particles, spawn, get: () => audioValue(asset, env.t, true), fastMath: false, print: () => {} };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  let t = Math.max(0, targetMs - 2500);
  env.t = t; env.delta = 16.7; runProcessFrame(program, objState, env);
  while (t < targetMs) { t = Math.min(targetMs, t + 16.7); env.t = t; env.delta = 16.7; runProcessFrame(program, objState, env); }
  return { particles, vars, env };
}

// fx0：半径突变量
const r0 = run(FX[0], 58000);
const samples = r0.vars.samples;
const radii = [];
for (let i = 0; i < samples; i++) {
  const p = r0.particles[i];
  radii.push(Math.hypot(p.pos[0], p.pos[1] - r0.vars.cy));
}
let worst = 0, wi = 0;
for (let i = 1; i < samples; i++) { const d = Math.abs(radii[i] - radii[i - 1]); if (d > worst) { worst = d; wi = i; } }
console.log('fx0 半径 min/max/mean =', Math.min(...radii).toFixed(3), Math.max(...radii).toFixed(3),
  (radii.reduce((a, b) => a + b, 0) / samples).toFixed(3), '| 最大相邻跳变', worst.toFixed(4), '在', (wi / samples * 360).toFixed(1) + '°');

// fx1：高度统计
const r1 = run(FX[1], 58000);
const ps = r1.particles;
const per = (r1.vars.f0 + r1.vars.f1 + r1.vars.f2) * r1.vars.slots;
console.log('fx1 粒子数', ps.length, 'per(半)', per);
// 每个槽位的包络（取该槽位第 0 层最上面那颗的 v）
const env = [];
for (let e = 0; e < r1.vars.slots; e++) env.push(ps[e * (r1.vars.f0 + r1.vars.f1 + r1.vars.f2) + (r1.vars.f0 - 1)].cf.v);
console.log('fx1 各槽包络 v:', env.map((x) => x.toFixed(2)).join(' '));
console.log('fx1 包络 min/max/极差 =', Math.min(...env).toFixed(3), Math.max(...env).toFixed(3), (Math.max(...env) - Math.min(...env)).toFixed(3));
// 顺带看这一段的 peak / loud 原始波动
const hop = Math.floor(58000 / (asset.durMs / asset.hopCount));
const win = (arr, n) => { const a = []; for (let i = hop; i < hop + n; i++) a.push(arr[i] / (arr === asset.peak || arr === asset.rms ? 65535 : 255)); return a; };
const pk = win(asset.peak, 40), ld = win(asset.rms, 40);
console.log('peak 40 hop 极差 =', (Math.max(...pk) - Math.min(...pk)).toFixed(3), ' loud 极差 =', (Math.max(...ld) - Math.min(...ld)).toFixed(3));