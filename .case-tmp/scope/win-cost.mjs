// 窗口长度对每帧成本的影响：winMax 越短 → 环上采样间隔 stp 越小 → 每帧要追加的段越多 → 越贵。
// 这段就是「有效余辉 vs 性能」的取舍表，用来挑一个既有干净窗口、又不让单帧超预算的值。
//
// 用法：node .case-tmp/scope/win-cost.mjs [--wins=20,30,40,60,80,130] [--time=20000,120000] [--warm=2500] [--measure=1500]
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
const num = (k, d) => { const v = args.find((a) => a.startsWith(`--${k}=`)); return v ? Number(v.slice(k.length + 3)) : d; };
const WINS = String(num('wins', '') || '20,30,40,60,80,130').replace(/[^\d.,]/g, '') === '' ? [] :
  (args.find((a) => a.startsWith('--wins=')) || '').slice(7).split(',').map(Number);
const TIMES = (args.find((a) => a.startsWith('--time=')) || '').slice(7).split(',').map(Number).map((s) => s);
const WARM = num('warm', 2500), MEASURE = num('measure', 1500);
const SEGS = num('segs', 0);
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

function makeFx(winMax) {
  const def = FX.find((f) => f.id === 'fx1');
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  vars.winMax = winMax;                     // winFallback 不动（署名那段靠它）
  if (SEGS) vars.segs = SEGS;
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

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
const med = (a) => (a.length ? a[a.length >> 1] : 0);

console.log(`segs=${SEGS || FX.find((f) => f.id === 'fx1').vars.segs}  dt=${DT}ms  预热 ${WARM}ms 测量 ${MEASURE}ms`);
console.log('窗口ms  每帧追加段  稳态中位  稳态p95  稳态最大  >3ms  |  实测 win');
for (const win of WINS) {
  const rig = makeFx(win);
  const { program, objState, env } = rig;
  const out = [];
  let winReal = 0, appends = 0;
  for (const target of TIMES) {
    let t = Math.max(0, target - WARM - MEASURE);
    env.t = t;
    runProcessFrame(program, objState, env);
    const from = Math.max(0, target - MEASURE);
    while (t < from) { t = Math.min(from, t + DT); env.t = t; runProcessFrame(program, objState, env); }
    const rows = [];
    while (t < target) {
      t = Math.min(target, t + DT);
      env.t = t;
      const stp = objState.globals.get('stp');
      const t0 = process.hrtime.bigint();
      runProcessFrame(program, objState, env);
      rows.push({ ms: Number(process.hrtime.bigint() - t0) / 1e6, stp, filled: objState.globals.get('filled') });
    }
    winReal = rows[rows.length - 1].stp * rig.vars.segs;
    appends = rows[0].stp ? DT / rows[0].stp : 0;
    out.push(...rows.filter((r) => r.filled >= rig.vars.segs).map((r) => r.ms));
  }
  out.sort((a, b) => a - b);
  const over = out.filter((x) => x > 3).length;
  console.log(`${String(win).padStart(5)}   ${appends.toFixed(0).padStart(9)}   ${med(out).toFixed(2).padStart(8)}  ${pct(out, 0.95).toFixed(2).padStart(7)}  ${pct(out, 1).toFixed(2).padStart(8)}  ${String(over).padStart(5)}  |  ${winReal.toFixed(1)}ms`);
}
