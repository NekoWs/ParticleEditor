// 片尾署名的可读性对照：同一时刻（默认 276.2s，用户在扫的署名段）只改「固定增益 × 有效窗口」，
// 一次出多张并排，判断哪种既清楚又不变形。
//
// 署名是「一笔一笔扫出来的字」：窗口太短只看到半句话，太长会把同一句叠糊。
// 所以这两档必须一起扫，不能只顾前面的图形。
//
// 用法：node .case-tmp/scope/ab-credits.mjs [时刻秒] [--gains=4,8.5,16,24] [--win=45,80,110] [--tau=8]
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
const T = Number(positional[0] ?? 276.2) * 1000;
const GAINS = ((args.find((a) => a.startsWith('--gains=')) || '').slice(8) || '4,8.5,16,24').split(',').map(Number);
const WINS = ((args.find((a) => a.startsWith('--win=')) || '').slice(6) || '45,80,110').split(',').map(Number);
const TAU = Number((args.find((a) => a.startsWith('--tau=')) || '').slice(6)) || 8;
const WARM = Number((args.find((a) => a.startsWith('--warm=')) || '').slice(7)) || 3000;
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', 'ab-credits.png');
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

function withWin(source, winMs) {
  const from = '    let win = winFallback', to = '    dim = 1.0';
  const a = source.indexOf(from), b = source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('找不到窗口赋值段');
  return source.slice(0, a) + `    let win = ${winMs}\n    reps = 1\n` + source.slice(b);
}

function makeFx(winMs, gain) {
  const def = FX.find((f) => f.id === 'fx1');
  const program = parseProgram(withWin(def.source, winMs));
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  vars.autoGain = 0; vars.gain = gain;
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
    view: { scale: gain, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, vars };
}

const acc = new Float32Array(PW * PH);
function inkFrame(rig) {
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
    const a = p.color[3];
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

function runTo(winMs, gain) {
  const rig = makeFx(winMs, gain);
  const { program, objState, env } = rig;
  const decay = Math.exp(-1 / TAU);
  acc.fill(0);
  // 只提前 WARM 秒起跑：环（5000 槽）与 JIT 都够热了，没必要从 0 跑到 282s（那要 4 万帧）
  let t = Math.max(0, T - WARM);
  env.t = t;
  runProcessFrame(program, objState, env);
  while (t < T) {
    t = Math.min(T, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
    for (let i = 0; i < acc.length; i++) acc[i] *= decay;
    inkFrame(rig);
  }
  return { segs: rig.particles.length };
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
  return { buf: b, ink: nz, mx };
}

const panels = [];
for (const winMs of WINS) {
  for (const g of GAINS) {
    const r = runTo(winMs, g);
    const p = toPng();
    console.log(`  窗口 ${String(winMs).padStart(4)}ms × 增益 ${String(g).padStart(5)} → 亮像素 ${String(p.ink).padStart(7)} 峰值累积 ${p.mx.toFixed(2)}`);
    panels.push(p.buf);
  }
}
const COLS = GAINS.length;
const W = PW * COLS, H = PH * Math.ceil(panels.length / COLS);
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, i) => {
  const ox = (i % COLS) * PW, oy = Math.floor(i / COLS) * PH;
  for (let y = 0; y < PH; y++) out.set(p.subarray(y * PW * 4, (y + 1) * PW * 4), ((oy + y) * W + ox) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`→ ${OUT} ${W}×${H}（列：增益 ${GAINS.join('/')}；行：窗口 ${WINS.join('/')}ms）`);
