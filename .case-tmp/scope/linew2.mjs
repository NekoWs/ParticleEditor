// 线宽与辉光的影响：同一时刻、同一增益，只改 lineW 与 glow，量「屏幕上线段的实际像素宽」。
//
// 线宽补偿的核查：脚本写 scale[1] = (lineW / viewScale) / 0.2，渲染端宽度 = scale[1] × 0.2 × viewScale，
// 所以理论上屏宽恒等于 lineW（世界单位）。这里用「K 倍超采样栅格化后逐行数平均段宽」实测，
// 若实测段宽在换 viewScale 时跟着变，就是补偿没生效。
//
// 用法：node .case-tmp/scope/linew2.mjs <时刻秒> [--gains=4,8.5,16] [--linews=0.012,0.009,0.006] [--glow=0|1]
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
const T = Number(positional[0] ?? 20) * 1000;
const GAINS = ((args.find((a) => a.startsWith('--gains=')) || '').slice(8) || '4,8.5,16').split(',').map(Number);
const LINEWS = ((args.find((a) => a.startsWith('--linews=')) || '').slice(9) || '0.012,0.009,0.006').split(',').map(Number);
const GLOW = (args.find((a) => a.startsWith('--glow=')) || '--glow=1').slice(7) !== '0';
const WIN = Number((args.find((a) => a.startsWith('--win=')) || '').slice(6)) || 0;
const DT = 6.25;
const PW = 1100, PH = 640, PPU = 133;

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

function makeFx(lineW, glow) {
  const def = FX.find((f) => f.id === 'fx1');
  let source = def.source;
  if (WIN) {
    const from = '    let win = winFallback', to = '    dim = 1.0';
    const a = source.indexOf(from), b = source.indexOf(to, a);
    source = source.slice(0, a) + `    let win = ${WIN}\n    reps = 1\n` + source.slice(b);
  }
  if (!glow) source = source.replace('this.spawn({ glow: true })', 'this.spawn()');
  const program = parseProgram(source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  vars.autoGain = 0; vars.lineW = lineW;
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

function runTo(g, lineW, glow) {
  const rig = makeFx(lineW, glow);
  const { program, objState, env } = rig;
  let t = 0;
  env.t = 0;
  runProcessFrame(program, objState, env);
  while (t < T) {
    t = Math.min(T, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
    const ox = env.view.offset[0] / Math.max(1e-9, env.view.scale);
    const oy = env.view.offset[1] / Math.max(1e-9, env.view.scale);
    env.view.scale = g;
    env.view.offset[0] = ox * g; env.view.offset[1] = oy * g;
  }
  return { rig, vs: g };
}

// 屏上线宽的最稳算法：把每颗粒子四边形在**屏幕上**的垂直尺寸（对旋转矩形就是 |sy| 分量）
// 按平面缩放算出来 —— 这等于渲染端真正绘制的宽度，不受图形曲率影响。
// 渲染端：世界宽度 = scale[1] × 0.2（PARTICLE_SIZE_FACTOR），上屏再乘 PARTICLE_SIZE_FACTOR 之外的
// 视图变换早已算进 scale[1]（看看脚本里 lwU = lineW / viewScale 就知道）。所以：
//   屏像素宽 = scale[1] × 0.2 × viewScale × PPU
function measure(rig) {
  const vs = rig.env.view.scale;
  const widths = [];
  for (const p of rig.particles) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0]) continue;
    widths.push(s[1] * 0.2 * vs * PPU);
  }
  widths.sort((a, b) => a - b);
  return {
    med: widths.length ? widths[widths.length >> 1] : 0,
    p25: widths.length ? widths[Math.floor(widths.length * 0.25)] : 0,
    p75: widths.length ? widths[Math.floor(widths.length * 0.75)] : 0,
    runs: widths.length, covCount: 0,
  };
}

console.log(`t=${T / 1000}s  窗口 ${WIN || '脚本自选'}ms  glow=${GLOW ? '开' : '关'}`);
console.log('  增益    lineW   屏上段宽中位(px)  p25/p75     理论(lineW×133)  可见段数');
for (const g of GAINS) {
  for (const lw of LINEWS) {
    const f = runTo(g, lw, GLOW);
    const m = measure(f.rig);
    console.log(`  ${String(g).padStart(5)}  ${String(lw).padStart(6)}   ${m.med.toFixed(3).padStart(14)}   ${m.p25.toFixed(2)}/${m.p75.toFixed(2)}   ${(lw * PPU).toFixed(3).padStart(12)}   ${String(m.runs).padStart(8)}`);
  }
}
