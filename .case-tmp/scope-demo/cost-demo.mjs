// 演示工程的每帧实测（cost.mjs 的简化版）：按 160fps（dt=6.25ms）逐帧推进，
// 报每帧脚本耗时、GC、>3ms 的帧，并给出「τ 上限」是怎么来的。
//
// 成本来源只有一条：**指数余辉要每帧把每一段的亮度重写一遍**（渲染端没有按年龄衰减这种东西）。
// 段数 ≈ cutExp×τ/segMs，所以每帧成本随 τ 线性涨；segsMax 上去以后，实测每段约 0.4µs。
//
// 用法：node .case-tmp/scope-demo/cost-demo.mjs [--tau=5,15,30,60,100,200] [--cap=7000] [--at=20000]
//        --cap=24000 放开段数上限（看纯物理窗口要多少钱）；
//        --ab 同时开等权帧积分对照束（fx2），量两条束一起跑的成本。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import v8 from 'node:v8';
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
const FXMOD = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope-demo', 'fx-demo.mjs')).href);

const args = process.argv.slice(2);
const num = (n, d) => { const h = args.find((a) => a.startsWith('--' + n + '=')); return h ? Number(h.slice(n.length + 3)) : d; };
const str = (n, d) => { const h = args.find((a) => a.startsWith('--' + n + '=')); return h ? h.slice(n.length + 3) : d; };
const DT = 6.25;                        // 160fps 的帧间隔（ms）
const AT = num('at', 20000);            // 测量时刻（20s 是最忙的一段之一）
const CAP = num('cap', FXMOD.FX.find((f) => f.id === 'fx1').vars.segsMax);   // 默认沿用工程面板上的 segsMax
const TAUS = str('tau', '5,15,30,60,100,200').split(',').map(Number);
const AB = args.includes('--ab');
// --preset=au|real：用 fx-demo.mjs 里的预设档覆盖主光束的面板变量（对比两种风格的每帧成本）
const PRESET = str('preset', '');
const PRESET_VARS = PRESET && FXMOD.presetOf && FXMOD.presetOf(PRESET) ? FXMOD.presetOf(PRESET) : {};
const WARM_MS = 4000, MEASURE_MS = 2000;

const WAV = path.join(root, '.case-tmp', 'scope-demo', 'sections', 'excerpt-55s-192k.wav');
const wavBytes = new Uint8Array(fs.readFileSync(WAV));
const wav = parseWav(wavBytes);
setAssetWavPcm('aud1', wavBytes, wav);
const AUDIO = {
  id: 'aud1', name: 'Primer', fmt: 'wav', st: 0, durMs: (wav.frames / wav.rate) * 1000,
  hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [], channels: wav.channels,
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
};

function makeFx(def, over) {
  const vars = { ...def.vars, ...over };
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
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
    get: () => audioValue(AUDIO, env.t, false, 1), fastMath: false, print: () => {},
    view: { scale: 1, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, vars };
}

const spaceUsed = (name) => {
  for (const s of v8.getHeapSpaceStatistics()) if (s.space_name === name) return s.space_used_size;
  return 0;
};
const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
const pct = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

function measure(label, rigs, segsTotal) {
  // 预热：把环补满 + 把 JIT 热起来（只跑不计时）
  let t = Math.max(0, AT - WARM_MS - MEASURE_MS);
  for (const r of rigs) { r.env.t = t; runProcessFrame(r.program, r.objState, r.env); }
  const from = Math.max(0, AT - MEASURE_MS);
  while (t < from) {
    t = Math.min(from, t + DT);
    for (const r of rigs) { r.env.t = t; runProcessFrame(r.program, r.objState, r.env); }
  }
  const rows = [];
  let gcMinor = 0, gcMajor = 0;
  while (t < AT) {
    t = Math.min(AT, t + DT);
    const h0 = [spaceUsed('new_space'), spaceUsed('old_space')];
    const t0 = process.hrtime.bigint();
    for (const r of rigs) { r.env.t = t; runProcessFrame(r.program, r.objState, r.env); }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const h1 = [spaceUsed('new_space'), spaceUsed('old_space')];
    if (h0[1] - h1[1] > 512 * 1024) gcMajor++;
    if (h0[0] - h1[0] > 512 * 1024) gcMinor++;
    rows.push(ms);
  }
  const over = rows.filter((x) => x > 3).length;
  console.log(`  ${label.padEnd(30)} 段 ${String(segsTotal).padStart(5)}  中位 ${med(rows).toFixed(2)}  p95 ${pct(rows, 0.95).toFixed(2)}  最大 ${Math.max(...rows).toFixed(2)} ms  ` +
    `GC minor×${gcMinor} major×${gcMajor}  ${over ? '>3ms 的帧 ' + over + '/' + rows.length : '全部 ≤3ms'}`);
  return { mid: med(rows), p95: pct(rows, 0.95), max: Math.max(...rows), over, segs: segsTotal };
}

console.log(`每帧脚本耗时 @160fps（dt=${DT}ms），测量时刻 ${AT}ms，预热 ${WARM_MS}ms / 测量 ${MEASURE_MS}ms，segsMax=${CAP}${AB ? '，两条束都开' : ''}`);
console.log('（成本 = 每帧重写全部段的亮度；渲染端成本不在这里，粒子数见「段」列）\n');

const beam = FXMOD.FX.find((f) => f.id === 'fx1');
const alt = FXMOD.FX.find((f) => f.id === 'fx2');
const results = [];
if (PRESET) {
  const SAMP = num('samp', 0);
  const rigs = [makeFx(beam, { ...PRESET_VARS, ...(SAMP > 0 ? { sampPerSeg: SAMP } : {}), segsMax: CAP })];
  if (AB) rigs.push(makeFx(alt, { on: 1 }));
  const win = PRESET_VARS.samples > 0 ? (PRESET_VARS.samples + ' 采样')
    : (PRESET_VARS.winMs > 0 ? PRESET_VARS.winMs + 'ms'
      : ((PRESET_VARS.cutExp || beam.vars.cutExp) * PRESET_VARS.tauMs) + 'ms（cutExp×τ）');
  console.log(`预设 ${PRESET}：${JSON.stringify(PRESET_VARS)}（窗口 ${win}ms，段 ${rigs[0].particles.length}）`);
  results.push({ tau: PRESET, ...measure(`  ${PRESET} 风格`, rigs, rigs[0].particles.length) });
} else for (const tau of TAUS) {
  const REAL = FXMOD.presetOf ? FXMOD.presetOf('original') : {};
  const rigs = [makeFx(beam, { ...REAL, tauMs: tau, segsMax: CAP })];
  if (AB) rigs.push(makeFx(alt, { on: 1 }));
  const segsTotal = rigs.reduce((n, r) => n + r.particles.length, 0);
  const win = rigs[0].vars.cutExp * tau;
  const stp = win / rigs[0].particles.length;
  console.log(`τ=${tau}ms：窗口 ${win.toFixed(0)}ms，时间步 ${stp.toFixed(4)}ms（含对照束共 ${segsTotal} 粒子）`);
  results.push({ tau, ...measure(`  τ=${tau}ms`, rigs, rigs[0].particles.length) });
}
if (AB) {
  const r = results[0];
  console.log(`\n对照组（fx2 单独，环长一帧，每帧只写新进来的段）：`);
  const rig = makeFx(alt, { on: 1 });
  measure('  等权帧积分（16.7ms 窗口）', [rig], rig.particles.length);
  void r;
}

console.log('\n汇总（只算主光束的段数；预算 3ms = 160fps）：');
const segMs = FXMOD.FX[1].vars.segMs;
const cutExp = FXMOD.FX[1].vars.cutExp;
for (const r of results) {
  const capped = typeof r.tau === 'number' && r.segs >= CAP - 1;
  console.log(`  ${typeof r.tau === 'number' ? 'τ=' + String(r.tau).padStart(3) + 'ms' : String(r.tau).padEnd(8)}  段 ${String(r.segs).padStart(5)}${capped ? '（顶到 segsMax，时间步被放大）' : '            '}  ` +
    `中位 ${r.mid.toFixed(2)}ms  ${r.mid <= 3 ? '✓ 在预算内' : '✗ 超预算 ' + (r.mid / 3).toFixed(2) + '×'}  （${(r.mid / r.segs * 1000).toFixed(2)} µs/段）`);
}
// 用「没顶到上限」的点做一次最小二乘（每帧耗时 ≈ a×段数 + b），再反推预算内的段数与 τ 上限
const fit = results.filter((r) => r.segs < CAP - 1);
if (fit.length >= 2) {
  const n = fit.length;
  const sx = fit.reduce((s, r) => s + r.segs, 0), sy = fit.reduce((s, r) => s + r.mid, 0);
  const sxx = fit.reduce((s, r) => s + r.segs * r.segs, 0), sxy = fit.reduce((s, r) => s + r.segs * r.mid, 0);
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const inter = (sy - slope * sx) / n;
  const segMaxBudget = Math.max(0, (3 - inter) / slope);
  console.log(`\n拟合（只取没顶上限的点）：每帧 ≈ ${(slope * 1e6).toFixed(0)}ns×段数 + ${inter.toFixed(2)}ms`);
  console.log(`预算 3ms → 段数 ≤ ${Math.round(segMaxBudget)} → τ ≤ ${(segMaxBudget * segMs / cutExp).toFixed(1)}ms（segMs=${segMs}、窗口=${cutExp}τ）`);
  const okTau = results.filter((r) => r.mid <= 3).map((r) => r.tau);
  console.log(`实测：segsMax=${CAP} 下 τ = ${okTau.join('/')}ms 的中位帧 ≤3ms。`);
}
process.exit(0);
