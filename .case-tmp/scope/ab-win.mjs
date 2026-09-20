// 固定增益下的窗口长度对照：同一时刻、同一增益，只改有效余辉窗口，看形状怎么变。
//
// 判定假设 2 用：如果窗口长短对「是不是粗带/密曲线」没有影响，说明带子的成因在音频本身
// （高频内容被点成密条纹），而不是窗口把不同包络的多次扫描叠在了一起。
//
// 做法：把 PICK 块里窗口赋值那段换掉（脚本的 win 有周期时取 reps×周期，只看 winMax 无效），
// 用 --wins=12,20,40,109 一次跑出多档，其余参数完全一致。
//
// 用法：node .case-tmp/scope/ab-win.mjs <时刻秒> [--wins=12,20,40,109] [--gain=16] [--tau=10] [--linew=]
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
const { encodePNG } = await import(src('export/png.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { FX, AUDIO_NAME } = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const T = Number(positional[0] ?? 8) * 1000;
const WINS = ((args.find((a) => a.startsWith('--wins=')) || '').slice(7) || '12,20,40,109').split(',').map(Number);
const GAIN = Number((args.find((a) => a.startsWith('--gain=')) || '').slice(7)) || 16;
const TAU = Number((args.find((a) => a.startsWith('--tau=')) || '').slice(6)) || 10;
const LINEW = Number((args.find((a) => a.startsWith('--linew=')) || '').slice(8)) || 0;
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', `ab-win-${positional[0] || 8}s.png`);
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
console.log(`t=${T / 1000}s  固定增益 ${GAIN}  余辉 τ=${TAU} 帧  窗口档位 ${WINS.join('/')}ms`);

// 把「let win = winFallback … dim = 1.0」整段换成固定窗口
function withWin(source, winMs) {
  const from = '    let win = winFallback';
  const to = '    dim = 1.0';
  const a = source.indexOf(from), b = source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('找不到窗口赋值段');
  return source.slice(0, a) + `    let win = ${winMs}\n    reps = 1\n` + source.slice(b);
}

function makeFx(def) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  vars.autoGain = 0; vars.gain = GAIN;               // 固定量程：增益只从 this.viewScale 来
  if (LINEW) vars.lineW = LINEW;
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
    view: { scale: GAIN, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, vars };
}

const acc = new Float32Array(PW * PH);

function inkFrame(rig, weight) {
  const vs = rig.env.view.scale, vo = rig.env.view.offset;
  const CX = PW / 2, CY = PH / 2;
  for (const p of rig.particles) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0]) continue;
    const px = p.pos[0] * vs + vo[0], py = p.pos[1] * vs + vo[1];
    const sx = s[0] * vs, sy = s[1] * vs;
    const hw = Math.max(0.5, sx * 0.2 * PPU / 2), hh = Math.max(0.5, sy * 0.2 * PPU / 2);
    const ang = p.billboard === false && p.rotation ? p.rotation[2] * Math.PI / 180 : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const cx = CX + px * PPU, cy = CY - py * PPU;
    const rw = Math.abs(hw * ca) + Math.abs(hh * sa), rh = Math.abs(hw * sa) + Math.abs(hh * ca);
    const x0 = Math.max(0, Math.floor(cx - rw)), x1 = Math.min(PW - 1, Math.ceil(cx + rw));
    const y0 = Math.max(0, Math.floor(cy - rh)), y1 = Math.min(PH - 1, Math.ceil(cy + rh));
    const a = p.color[3] * weight;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const lx = dx * ca - dy * sa;
        if (lx < -hw || lx > hw) continue;
        const ly = -(dx * sa + dy * ca);
        if (ly < -hh || ly > hh) continue;
        acc[y * PW + x] += a;
      }
    }
  }
}

function runTo(def) {
  const rig = makeFx(def);
  const { program, objState, env } = rig;
  const decay = Math.exp(-1 / TAU);
  acc.fill(0);
  let t = 0;
  env.t = 0;
  runProcessFrame(program, objState, env);
  while (t < T) {
    t = Math.min(T, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
    for (let i = 0; i < acc.length; i++) acc[i] *= decay;
    inkFrame(rig, 1);
  }
  return { win: objState.globals.get('stp') * rig.vars.segs, segs: rig.particles.length };
}

function toPng() {
  const b = new Uint8Array(PW * PH * 4);
  let mx = 1e-6, nz = 0;
  for (let i = 0; i < acc.length; i++) { if (acc[i] > mx) mx = acc[i]; if (acc[i] > 0) nz++; }
  const lg = Math.log1p(1000);
  for (let i = 0; i < acc.length; i++) {
    const v = acc[i];
    if (v <= 0) { b[i * 4] = 0; b[i * 4 + 1] = 0; b[i * 4 + 2] = 0; b[i * 4 + 3] = 255; continue; }
    const g = Math.min(1, Math.log1p(v / mx * 1000) / lg);
    b[i * 4] = 25 + 90 * g; b[i * 4 + 1] = 35 + 220 * g; b[i * 4 + 2] = 25 + 120 * g; b[i * 4 + 3] = 255;
  }
  return { buf: b, nz };
}

const base = FX.find((f) => f.id === 'fx1');
const panels = [];
for (const w of WINS) {
  const def = { ...base, source: withWin(base.source, w) };
  const r = runTo(def);
  const p = toPng();
  console.log(`  窗口 ${String(w).padStart(5)}ms → 实际 win=${r.win.toFixed(1)}ms  亮像素 ${p.nz}`);
  panels.push(p.buf);
}
const W = PW * panels.length, H = PH;
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, i) => {
  for (let y = 0; y < PH; y++) out.set(p.subarray(y * PW * 4, (y + 1) * PW * 4), (y * W + i * PW) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`→ ${OUT}（左到右：窗口 ${WINS.join('/')}ms）`);
