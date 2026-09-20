// 调试：把环里的状态摊开看（有多少段亮着、权重分布、时间跨度对不对）。
// 用法：node .case-tmp/scope-demo/ring-dump.mjs [--at=20000] [--tau=20] [--warm=2600]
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
const FXMOD = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope-demo', 'fx-demo.mjs')).href);

const args = process.argv.slice(2);
const num = (n, d) => { const h = args.find((a) => a.startsWith('--' + n + '=')); return h ? Number(h.slice(n.length + 3)) : d; };
const AT = num('at', 20000), TAU = num('tau', 20), WARM = num('warm', 2600), DT = 6.25;

const WAV = path.join(root, '.case-tmp', 'scope-demo', 'sections', 'excerpt-55s-192k.wav');
const wavBytes = new Uint8Array(fs.readFileSync(WAV));
const wav = parseWav(wavBytes);
setAssetWavPcm('aud1', wavBytes, wav);
const AUDIO = {
  id: 'aud1', name: 'Primer', fmt: 'wav', st: 0, durMs: (wav.frames / wav.rate) * 1000,
  hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [], channels: wav.channels,
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
};

const def = FXMOD.FX.find((f) => f.id === 'fx1');
const vars = { ...def.vars, tauMs: TAU };
const program = parseProgram(def.source);
const objState = createObjectState(1);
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
let t = Math.max(0, AT - WARM);
env.t = t;
runProcessFrame(program, objState, env);
while (t < AT) { t = Math.min(AT, t + DT); env.t = t; runProcessFrame(program, objState, env); }

const g = (n) => objState.globals.get(n);
const segs = g('segs'), stp = g('stp'), wn = g('wn'), filled = g('filled'), nt = g('nt');
console.log(`t=${AT} τ=${TAU} segs=${segs} stp=${stp.toFixed(5)}ms 环覆盖 ${(segs * stp).toFixed(2)}ms`);
console.log(`wn=${wn} filled=${filled} nt=${nt.toFixed(3)} prog=${env.t.toFixed(3)}（nt 落后 prog ${(env.t - nt).toFixed(3)}ms）`);
const wt = g('wt'), rx = g('rx'), ry = g('ry'), lk = g('lk');
let lit = 0, sum = 0;
for (let k = 0; k < filled; k++) { if (wt[k] > 0.005) lit++; sum += wt[k]; }
console.log(`权重 >0.005 的段 ${lit} / ${filled}；权重和 ${sum.toFixed(2)}；采样和 sumX=${g('sumX').toFixed(3)} sumY=${g('sumY').toFixed(3)}`);
// 权重分布：按「真实年龄」分档。环是卷起来的，槽号顺序 ≠ 年龄顺序：
// 年龄(槽 k) = ((wn-1-k) mod segs) × stp
console.log('按真实年龄分档：');
const ageOf = (k) => (((wn - 1 - k) % segs) + segs) % segs * stp;
const buckets = Array.from({ length: 10 }, () => ({ n: 0, w: 0, len: 0, a0: 1e9, a1: -1e9 }));
for (let k = 0; k < filled; k++) {
  const a = ageOf(k);
  const b = Math.min(9, Math.floor(a / (segs * stp) * 10));
  const bk = buckets[b];
  bk.n++; bk.w += wt[k]; bk.len += lk[k];
  if (a < bk.a0) bk.a0 = a;
  if (a > bk.a1) bk.a1 = a;
}
buckets.forEach((bk, b) => console.log(`  ${b}: ${bk.a0.toFixed(1)}~${bk.a1.toFixed(1)}ms  ${bk.n} 段  平均权重 ${(bk.w / Math.max(bk.n, 1)).toFixed(4)}  平均段长 ${(bk.len / Math.max(bk.n, 1)).toExponential(3)}`));
console.log('抽查 16 个槽（槽号 / 真实年龄 / 权重 / 段长）：');
for (let i = 0; i < 16; i++) {
  const k = Math.floor(segs * i / 16);
  console.log(`  槽 ${String(k).padStart(4)}  年龄 ${ageOf(k).toFixed(2)}ms  权重 ${wt[k].toFixed(5)}  段长 ${lk[k].toExponential(3)}`);
}
// 画一小段轨迹（前 60 个采样点），看图形本身
console.log('最近 24 个采样点（rx, ry）：');
const pts = [];
for (let i = 0; i < 24; i++) {
  const k = ((wn - 1 - i) % segs + segs) % segs;
  pts.push(`(${rx[k].toFixed(4)},${ry[k].toFixed(4)})`);
}
console.log('  ' + pts.join(' '));
// 一个 Y 周期内的路径长度（采样单位）：看图形是被扫了多少遍
let path1 = 0, pathAll = 0;
for (let k = 0; k < filled; k++) pathAll += lk[k];
for (let k = Math.max(0, wn - 66); k < wn; k++) path1 += lk[k];
console.log(`环内总路径长 ${pathAll.toFixed(2)}（采样单位）；最近 66 段（≈1 个 Y 周期）路径长 ${path1.toFixed(2)}`);
process.exit(0);
