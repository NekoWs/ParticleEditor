// 量「自动量程到底把图形放大了多少、又在多大范围内抖」：
// 逐帧跑真实 fx1，把 this.viewScale / viewOffset / 窗口(win) / reps / stp 记下来。
//
// 关注三件事：
//   ① 图形在屏上的占比：迹线的归一化几何半径 × viewScale ≈ 世界半幅，再除以屏半幅就是占比。
//      原片蝴蝶结占画面约 20% ⇒ 反推「应该用多大的固定 viewScale」。
//   ② 增益抖动：相邻重扫之间的相对变化（假设 1 说它把迹线抹开，这里给证据）。
//   ③ 窗口长度 win 随时间怎么变（假设 2：一个周期 vs 固定短窗）。
//
// 用法：node .case-tmp/scope/gains.mjs [时刻列表秒] [--frames=800] [--sr=...] [--var=...]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = (await import('node-web-audio-api')).OfflineAudioContext;

const { setAssetWavPcm } = await import(src('objects/audio-pcm.js'));
const { parseWav } = await import(src('objects/wav-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { FX, AUDIO_NAME } = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const TIMES = (positional[0] || '2,5,8,20,120,276').split(',').map(Number).map((s) => s * 1000);   // 入参是秒
console.log('时刻(ms):', TIMES.join(', '));
const FRAMES = Number((args.find((a) => a.startsWith('--frames=')) || '').slice(9)) || 400;
const VAR_OVERRIDES = Object.fromEntries(args.filter((a) => a.startsWith('--var='))
  .map((a) => { const [k, v] = a.slice(6).split(':'); return [k, Number(v)]; }));
const DT = 6.25;

const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const unpacked = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = (unpacked.doc.audios || []).find((x) => x.name === AUDIO_NAME);
const wavBytes = unpacked.audio.get(a0.id);
const wav = parseWav(wavBytes);
setAssetWavPcm(a0.id, wavBytes, wav);
const asset = {
  id: a0.id, name: a0.name, fmt: a0.fmt, st: a0.st || 0, durMs: a0.durMs, hopCount: a0.hopCount,
  bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null, channels: wav.channels,
};
console.log(`音频 ${asset.name}: ${wav.channels}ch ${wav.rate}Hz`);

function makeFx(def) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  Object.assign(vars, VAR_OVERRIDES);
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
    t: 0, st: 0, duration: 0, maxMs: 0, delta: DT, vars, particles, spawn,
    get: () => audioValue(asset, env.t, false, 1), fastMath: false, print: () => {},
    view: { scale: 1, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, vars };
}

const base = FX.find((f) => f.id === 'fx1');
const r = makeFx(base);
const { program, objState, env, vars } = r;
const G = (k) => objState.globals.get(k);

// 图形在屏上的实际半径：看粒子位置（脚本写的归一化几何）的 |x| / |y| 99 分位，
// 乘 viewScale 就是世界半径；再除以屏半幅得到「图形占画面多少」。
function figureRadius() {
  const xs = [], ys = [];
  for (const p of r.particles) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0]) continue;                       // scale=0 是藏起来的段，不算图形
    xs.push(Math.abs(p.pos[0]));
    ys.push(Math.abs(p.pos[1]));
  }
  const q = (a) => { if (!a.length) return 0; a.sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * 0.99))]; };
  return { rx: q(xs), ry: q(ys), n: xs.length };
}

console.log(`fx1 vars: segs=${vars.segs} lineW=${vars.lineW} gain=${vars.gain} winMax=${vars.winMax} winFallback=${vars.winFallback}`);
console.log('屏半幅：半宽 3.3 / 半高 2.45 世界单位');

for (const target of TIMES) {
  // 从 target 前 warm 走逐帧推进，保证环与 JIT 都热
  let t = Math.max(0, target - 3000);
  env.t = t;
  runProcessFrame(program, objState, env);
  const rows = [];
  while (t < target) {
    t = Math.min(target, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
    rows.push({
      t,
      vs: env.view.scale,
      ox: env.view.offset[0], oy: env.view.offset[1],
      win: G('stp') * vars.segs,
      stp: G('stp'), reps: G('reps'), dim: G('dim'), frame: G('frame'),
      nextSearch: G('nextSearch'),
    });
  }
  const last = rows[rows.length - 1];
  const fr = figureRadius();
  console.log(`  图形几何半径（归一化）：x ${fr.rx.toFixed(4)}  y ${fr.ry.toFixed(4)}（${fr.n} 段可见）` +
    ` ⇒ 世界半径 x ${(fr.rx * last.vs).toFixed(3)} / 屏半宽 3.3 = ${(fr.rx * last.vs / 3.3 * 100).toFixed(1)}%` +
    `  y ${(fr.ry * last.vs).toFixed(3)} / 屏半高 2.45 = ${(fr.ry * last.vs / 2.45 * 100).toFixed(1)}%`);
  const tail = rows.slice(-Math.ceil(1000 / DT));
  const vsAll = rows.map((x) => x.vs);
  const vsTail = tail.map((x) => x.vs);
  const uniq = [...new Set(vsAll.map((v) => v.toFixed(6)))];
  const mn = Math.min(...vsTail), mx = Math.max(...vsTail);
  const med = [...vsTail].sort((a, b) => a - b)[vsTail.length >> 1];
  // 一次重扫之间增益的最大相对跳变
  let maxJump = 0;
  for (let i = 1; i < tail.length; i++) {
    const d = Math.abs(tail[i].vs - tail[i - 1].vs) / Math.max(1e-9, tail[i - 1].vs);
    if (d > maxJump) maxJump = d;
  }
  console.log(`\n=== t=${target}ms ===`);
  console.log(`  viewScale 末帧 ${last.vs.toFixed(4)}  最后 1s 区间 [${mn.toFixed(4)}, ${mx.toFixed(4)}] 中位 ${med.toFixed(4)}` +
    `  1s 内不同取值 ${new Set(vsTail.map((v) => v.toFixed(4))).size} 个  最大相邻跳变 ${(maxJump * 100).toFixed(2)}%`);
  console.log(`  viewOffset 末帧 (${last.ox.toFixed(4)}, ${last.oy.toFixed(4)})  窗口 win=${last.win.toFixed(3)}ms  stp=${last.stp.toFixed(5)}ms  reps=${last.reps}  dim=${last.dim.toFixed(3)}`);
  // 图形占屏比例：几何半径 × viewScale / 屏半幅。几何半径用环内采样去均值后的 |值| 99 分位估算（见下）
  console.log(`  段几何：屏上线宽 = lineW = ${vars.lineW} 世界单位 = ${(vars.lineW * 133).toFixed(2)}px（133px/世界单位）`);
  const shown = rows.filter((x, i) => i % Math.max(1, Math.floor(rows.length / 8)) === 0).slice(0, 8);
  console.log('  采样（每 ~' + Math.round(rows.length / 8) + ' 帧）：' +
    shown.map((x) => `${x.t.toFixed(0)}ms:vs=${x.vs.toFixed(3)}`).join('  '));
}
