// 量光束脚本每帧的开销，按 160fps 的 6.25ms 预算看够不够。
// 用法：node .case-tmp/scope/cost.mjs [--probe] [--segs=5000]
//
// --probe：先量清楚钱花在哪（三条独立小程序）：
//   ① a.sampleAt 单次成本：逐段采样就是「2 次/新增段」
//   ② 一段粒子写入（position/rotation/scale/color）单次成本：每帧写「段数」次
//   ③ 触发搜索 + 包络一整块：脚本里按 trigEvery 节流，取真实脚本「重扫帧 − 稳态帧」的差
// 默认：跑真实 fx.mjs 的 fx1，按 160fps（dt=6.25ms）逐帧推进，报 20000/120000/276200ms 三处的
//       稳态帧 / 重扫帧每帧脚本耗时。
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
const { unpackProject } = await import(src('project/project-file.js'));
const { FX, AUDIO_NAME } = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);

const args = process.argv.slice(2);
const PROBE = args.includes('--probe');
const SEGS_OVERRIDE = Number((args.find((a) => a.startsWith('--segs=')) || '').slice(7)) || 0;
// --var=name:value 覆盖 fx1 的同名变量（调试用）
const VAR_OVERRIDES = Object.fromEntries(args.filter((a) => a.startsWith('--var='))
  .map((a) => { const [k, v] = a.slice(6).split(':'); return [k, Number(v)]; }));
const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const DT = 6.25;                       // 160fps 的帧间隔（ms）
const WARM_MS = Number((args.find((a) => a.startsWith('--warm=')) || '').slice(7)) || 3000;
const MEASURE_MS = Number((args.find((a) => a.startsWith('--measure=')) || '').slice(10)) || 3000;
const TIMES = [20000, 120000, 276200];

// —— 音频：读工程容器里的 WAV 原始字节，按文件采样率直接寻址（与编辑器、预览同一份数据）——
const unpacked = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
const a0 = (unpacked.doc.audios || []).find((x) => x.name === AUDIO_NAME);
if (!a0) throw new Error('工程里没有音频对象: ' + AUDIO_NAME);
const wavBytes = unpacked.audio.get(a0.id);
const wav = parseWav(wavBytes);
setAssetWavPcm(a0.id, wavBytes, wav);
const asset = {
  id: a0.id, name: a0.name, fmt: a0.fmt, st: a0.st || 0, durMs: a0.durMs, hopCount: a0.hopCount,
  bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
  channels: wav.channels,
};
console.log(`音频 ${asset.name}: ${wav.channels}ch ${wav.rate}Hz ${(asset.durMs / 1000).toFixed(1)}s`);

// 最小 fx 运行环境（与 preview.mjs 同构）
function makeFx(def, extraVars) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  Object.assign(vars, extraVars || {}, VAR_OVERRIDES);
  if (SEGS_OVERRIDE > 0) vars.segs = SEGS_OVERRIDE;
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
    view: { scale: 1, offset: [0, 0, 0] },   // 函数对象级视图变换（脚本 this.viewScale/this.viewOffset）
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, vars };
}

// fn 每次调用做 units 件同样的事，报「每件」的成本
const perCall = (label, fn, n, units) => {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) fn(i);
  const us = Number(process.hrtime.bigint() - t0) / 1e3;
  console.log(`  ${label}: ${(us / (n * units)).toFixed(3)} µs/次（${n} 帧 × ${units} 次）`);
  return us / (n * units);
};

const base = FX.find((f) => f.id === 'fx1');
const plainVars = { ...base.vars };
delete plainVars.segs;

if (PROBE) {
  console.log('分项测量：');
  // ① sampleAt
  {
    const def = { seed: 1, vars: { ...plainVars, N: 2000 }, source: 'func process() {\n  let a = this.get("Primer")\n  let s = 0\n  let i = 0\n  while (i < N) {\n    s = s + a.sampleAt(1000 + i * 0.01, 0) + a.sampleAt(1000 + i * 0.01, 1)\n    i = i + 1\n  }\n  if (s > 1e30) { print(s) }\n}' };
    const r = makeFx(def);
    r.env.t = 60000;
    runProcessFrame(r.program, r.objState, r.env);
    perCall('① sampleAt（1 次调用）', () => runProcessFrame(r.program, r.objState, r.env), 50, 4000);
  }
  // ② 一段粒子写入（4 个字段，与 fx1 写段时同一套）
  {
    const def = { seed: 1, vars: { ...plainVars, N: 5000 }, source: 'func setup() {\n  let i = 0\n  while (i < N) {\n    this.spawn()\n    i = i + 1\n  }\n}\nfunc process() {\n  let k = 0\n  while (k < N) {\n    let p = this.particles[k]\n    p.position = [k * 0.001, 0.5, 0]\n    p.rotation = [0, 0, 45]\n    p.scale = vec2(0.06, 0.06)\n    p.color = color(0.3, 1.0, 0.5, 0.2)\n    k = k + 1\n  }\n}' };
    const r = makeFx(def);
    runProcessFrame(r.program, r.objState, r.env);
    perCall('② 一段粒子写入（position+rotation+scale+color）', () => runProcessFrame(r.program, r.objState, r.env), 40, 5000);
  }
  // ③ 数组读 + 比较的循环（fx1 取包络那一段的形状）：N 次；同时对比「包在 if 块里」的写法
  {
    const body = (wrap) => {
      const loop = '  let envX = 0\n  let envY = 0\n  let ke = 0\n  let av = 0\n  while (ke < N) {\n    av = rx[ke]\n    if (av > envX) { envX = av }\n    if (0 - av > envX) { envX = 0 - av }\n    av = ry[ke]\n    if (av > envY) { envY = av }\n    if (0 - av > envY) { envY = 0 - av }\n    ke = ke + 4\n  }\n';
      return 'let rx = []\nlet ry = []\nlet ff = 0\nfunc setup() {\n  let i = 0\n  while (i < N) {\n    rx.push(rand(i))\n    ry.push(rand(i + 1))\n    i = i + 1\n  }\n}\nfunc process() {\n  ff = ff + 1\n' +
        (wrap ? '  if (ff > 0) {\n' + loop.replace(/^ {2}/gm, '    ') + '    if (envX + envY > 1e30) { print(envX) }\n  }\n' : loop + '  if (envX + envY > 1e30) { print(envX) }\n') + '}';
    };
    for (const wrap of [false, true]) {
      const r = makeFx({ seed: 1, vars: { ...plainVars, N: 3000 }, source: body(wrap) });
      runProcessFrame(r.program, r.objState, r.env);
      perCall(`③ 数组读+比较循环（750 次/帧${wrap ? '，包在 if 块里' : ''}）`, () => runProcessFrame(r.program, r.objState, r.env), 40, 750);
    }
  }
  // ④ 触发搜索那种 sampleAt（每帧 700 次，时刻在 120s 附近、两个声道各半）
  {
    const def = { seed: 1, vars: { ...plainVars, N: 700 }, source: 'func process() {\n  let a = this.get("Primer")\n  let s = 0\n  let i = 0\n  while (i < N) {\n    let lag = 6 + i % 135\n    let off = lag * (i % 4) / 4\n    s = s + a.sampleAt(120000 - off, 0) - a.sampleAt(120000 - lag - off, 0)\n    s = s + a.sampleAt(120000 - off, 1) - a.sampleAt(120000 - lag - off, 1)\n    i = i + 1\n  }\n  if (s > 1e30) { print(s) }\n}' };
    const r = makeFx(def);
    r.env.t = 120000;
    runProcessFrame(r.program, r.objState, r.env);
    perCall('④ 触发搜索式 sampleAt（2800 次/帧）', () => runProcessFrame(r.program, r.objState, r.env), 20, 2800);
  }
  process.exit(0);
}

// —— 真实 fx1：160fps 逐帧推进 ——
const r = makeFx(base);
const { program, objState, env, vars } = r;

// --bisect：把 fx1 脚本里的几段替换掉，单独量「重扫帧」的成本，定位到底哪一段贵
if (args.includes('--bisect')) {
  const src = base.source;
  const cut = (s, from, to, replacement = '') => {
    const a = s.indexOf(from);
    const b = s.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error('找不到要裁的片段: ' + from.slice(0, 40));
    return s.slice(0, a) + replacement + s.slice(b);
  };
  const ENV_FROM = '    let envX = 0';
  const COARSE_FROM = '    let bestP = 0';
  const COARSE_TO = '    // ①b 细扫';
  const FINE_FROM = '    let fineD = bestD';
  const FINE_TO = '    // ② 窗口';
  const LAY_FROM = '    let tg = gain * size';
  const LAY_TO = '    // ⑤ 环的采样间隔';
  const variants = {
    '原样': src,
    '去掉包络': cut(src, ENV_FROM, LAY_FROM, '    let envX = 1\n    let envY = 1\n'),
    '去掉粗扫': cut(src, COARSE_FROM, COARSE_TO, '    let bestP = 6\n    let bestD = 0\n'),
    '去掉细扫': cut(src, FINE_FROM, FINE_TO, '    let fineD = 0\n    let fineP = 6\n'),
    '去掉布局段': cut(src, LAY_FROM, LAY_TO, '    let tg = g\n    let td = dim\n    let tox = ox\n    let toy = oy\n'),
    '去掉粗+细+包络': cut(cut(cut(src, COARSE_FROM, COARSE_TO, '    let bestP = 6\n    let bestD = 0\n'), FINE_FROM, FINE_TO, '    let fineD = 0\n    let fineP = 6\n'), ENV_FROM, LAY_FROM, '    let envX = 1\n    let envY = 1\n'),
  };
  for (const [name, source] of Object.entries(variants)) {
    const def = { ...base, source };
    const rr = makeFx(def);
    let t = Math.max(0, 120000 - WARM_MS);
    rr.env.t = t;
    runProcessFrame(rr.program, rr.objState, rr.env);
    const scans = [], steady = [];
    while (t < 120000) {
      t = Math.min(120000, t + DT);
      rr.env.t = t;
      const g0 = rr.objState.globals.get('g');
      const t0 = process.hrtime.bigint();
      runProcessFrame(rr.program, rr.objState, rr.env);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const frame = rr.objState.globals.get('frame');
      const relayout = rr.objState.globals.get('g') !== g0;
      if (rr.objState.globals.get('nextSearch') === frame + vars.trigEvery) scans.push(ms);
      else if (!relayout) steady.push(ms);
    }
    const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
    console.log(`  ${name.padEnd(16)} 重扫帧 ×${String(scans.length).padStart(3)} 中位 ${med(scans).toFixed(2)}ms  稳态帧 中位 ${med(steady).toFixed(2)}ms`);
  }
  process.exit(0);
}

if (args.includes('--frames')) {
  const target = TIMES[1];
  let t = Math.max(0, target - 100);
  env.t = t;
  runProcessFrame(program, objState, env);
  let n = 0;
  while (t < target && n < 40) {
    t = Math.min(target, t + DT);
    env.t = t;
    const w0 = objState.globals.get('wn');
    const nt0 = objState.globals.get('nt');
    const stp0 = objState.globals.get('stp');
    const t0 = process.hrtime.bigint();
    runProcessFrame(program, objState, env);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const w1 = objState.globals.get('wn');
    const segs = vars.segs;
    const dWn = ((w1 - w0) % segs + segs) % segs;
    console.log(`  t=${t.toFixed(1)} ${ms.toFixed(2)}ms  追加 ${dWn}  落后 prog ${(env.t - nt0).toFixed(1)}ms stp=${stp0.toFixed(4)} frame=${objState.globals.get('frame')} next=${objState.globals.get('nextSearch')}`);
    n++;
  }
  process.exit(0);
}


// --gain：只看每次重扫时自动量程目标的相对变化（决定「整环重排」阈值能开多大）
if (args.includes('--gain')) {
  for (const target of TIMES) {
    let t = Math.max(0, target - 400);
    env.t = t;
    runProcessFrame(program, objState, env);
    const changes = [];
    const gains = [];
    const offs = [];
    let lastG = objState.globals.get('g');
    let lastOx = objState.globals.get('ox');
    let lastOy = objState.globals.get('oy');
    let lastNext = objState.globals.get('nextSearch');
    while (t < target) {
      t = Math.min(target, t + DT);
      env.t = t;
      runProcessFrame(program, objState, env);
      const g = objState.globals.get('g');
      const ox = objState.globals.get('ox');
      const oy = objState.globals.get('oy');
      const next = objState.globals.get('nextSearch');
      if (next !== lastNext) {              // 这一帧刚重扫过
        lastNext = next;
        gains.push({ rel: Math.abs(g - lastG) / lastG });
        offs.push({ world: Math.max(Math.abs(ox - lastOx), Math.abs(oy - lastOy)) * g });
      }
      if (g !== lastG) {
        changes.push(Math.abs(g - lastG) / lastG);
        lastG = g;
      }
      lastOx = ox;
      lastOy = oy;
    }
    changes.sort((a, b) => a - b);
    const pct = (p) => (changes.length ? (changes[Math.min(changes.length - 1, Math.floor(changes.length * p))] * 100).toFixed(2) + '%' : '-');
    console.log(`t=${target}ms  ${changes.length} 次布局更新 / ${Math.round(WARM_MS / DT)} 帧  相对增益变化 中位 ${pct(0.5)} p90 ${pct(0.9)} 最大 ${pct(0.999)}`);
    const gd = gains.map((x) => x.rel).sort((a, b) => a - b);
    const od = offs.map((x) => x.world).sort((a, b) => a - b);
    const q = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
    console.log(`            每次重扫的目标变化：增益 |Δg|/g 中位 ${(q(gd, 0.5) * 100).toFixed(2)}% p90 ${(q(gd, 0.9) * 100).toFixed(2)}% 最大 ${(q(gd, 0.999) * 100).toFixed(2)}%` +
      `  |  偏移 |Δo|×g 中位 ${(q(od, 0.5) * 1000).toFixed(1)}‰ 世界 p90 ${(q(od, 0.9) * 1000).toFixed(1)}‰ 最大 ${(q(od, 0.999) * 1000).toFixed(1)}‰`);
  }
  process.exit(0);
}

console.log(`fx1: ${r.particles.length} 粒子（segs=${vars.segs}）线宽 ${vars.lineW} 世界单位，触发/量程每 ${vars.trigEvery} 帧重扫一次，dt=${DT}ms`);
console.log('稳态帧 = 没有触发重扫、且环已补满；重扫帧 = 这一帧跑了触发搜索/量程；重建帧 = 环还没补满（首帧/倒退重建后分帧补）');

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

// GC 观测：PerformanceObserver 是异步派发的，同步测量循环里收不到事件；改成看 V8 堆空间前后差值：
// new_space 掉（scavenge 回收新生代）= minor，old_space 掉 = major。
const spaceUsed = (name) => {
  for (const s of v8.getHeapSpaceStatistics()) if (s.space_name === name) return s.space_used_size;
  return 0;
};
const heapNow = () => [spaceUsed('new_space'), spaceUsed('old_space')];
let gcEvents = [];

for (const target of TIMES) {
  // 预热长度可调：JIT 要把 process 里那些节流分支（触发/量程）也编译热了才代表真实播放时的成本
  let t = Math.max(0, target - WARM_MS - MEASURE_MS);
  env.t = t;
  runProcessFrame(program, objState, env);          // 首帧：建环（分帧补，这里只补第一块）
  const measureFrom = Math.max(0, target - MEASURE_MS);
  while (t < measureFrom) {                          // 预热段：只跑不计时（JIT + 补环都在这里完成）
    t = Math.min(measureFrom, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
  }
  const rows = [];
  gcEvents = [];
  while (t < target) {
    t = Math.min(target, t + DT);
    env.t = t;
    const filled = objState.globals.get('filled') || 0;
    const h0 = heapNow();
    const t0 = process.hrtime.bigint();
    runProcessFrame(program, objState, env);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const h1 = heapNow();
    const frame = objState.globals.get('frame');
    const stp = objState.globals.get('stp');
    // 这一帧里回收掉了哪一代（掉 512KB 以上才算一次 GC）
    const kinds = [];
    if (h0[1] - h1[1] > 512 * 1024) kinds.push('major');
    if (h0[0] - h1[0] > 512 * 1024) kinds.push('minor');
    if (kinds.length) gcEvents.push({ ms, kinds });
    rows.push({
      ms, gcKinds: kinds,
      filling: filled < vars.segs,     // 这一帧开始前环还没满 → 重建帧
      searches: objState.globals.get('nextSearch') === frame + vars.trigEvery,
      appends: DT / stp,
    });
  }
  const pick = (f) => rows.filter(f).map((x) => x.ms).sort((a, b) => a - b);
  const steady = pick((x) => !x.searches && !x.filling);
  const scan = pick((x) => x.searches && !x.filling);
  const fill = pick((x) => x.filling);
  const med = (a) => (a.length ? a[a.length >> 1] : 0);
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const max = (a) => (a.length ? a[a.length - 1] : 0);
  const all = rows.map((x) => x.ms).sort((a, b) => a - b);
  console.log(
    `t=${target}ms  每帧新增段 ≈ ${rows[0].appends.toFixed(0)}  |  全部 ${rows.length} 帧：中位 ${med(all).toFixed(2)} 均值 ${mean(all).toFixed(2)} p95 ${pct(all, 0.95).toFixed(2)} 最大 ${max(all).toFixed(2)} ms`
  );
  console.log(
    `           稳态帧 ×${steady.length}：中位 ${med(steady).toFixed(2)} p95 ${pct(steady, 0.95).toFixed(2)} 最大 ${max(steady).toFixed(2)}` +
    `  |  触发重扫帧 ×${scan.length}：中位 ${med(scan).toFixed(2)} p95 ${pct(scan, 0.95).toFixed(2)} 最大 ${max(scan).toFixed(2)}` +
    `  |  补环/重建帧 ×${fill.length}：中位 ${med(fill).toFixed(2)} 最大 ${max(fill).toFixed(2)} ms`
  );
  // GC 汇总：多少帧里发生了 minor / major，以及这些帧的耗时分布
  const minor = gcEvents.filter((g) => g.kinds.includes('minor'));
  const major = gcEvents.filter((g) => g.kinds.includes('major'));
  const fmt = (a) => (a.length ? `${a.length} 帧（中位 ${med(a.map((x) => x.ms)).toFixed(2)} 最大 ${Math.max(...a.map((x) => x.ms)).toFixed(2)}ms）` : '无');
  console.log(`           GC：minor ${fmt(minor)}  |  major ${fmt(major)}`);
  const over = rows.filter((x) => x.ms > 3);
  console.log(`           >3ms 的帧 ×${over.length}` +
    (over.length ? `：${over.map((x) => `${x.ms.toFixed(1)}ms[${x.gcKinds.join('+') || '非GC'}]`).slice(0, 5).join('；')}` : ''));
}
process.exit(0);
