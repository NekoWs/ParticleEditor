// 对齐验证：在 276.320 / 276.370 / 276.410 三个时刻，用不同窗口长度各渲一帧，
// 看「哪一行字是亮的」—— 拿这个和原视频三帧对照，就能标定有效余辉到底多长。
//
// 输出：① 每个（时刻 × 窗口）的「亮部落在哪一行」表（按墨水量加权）
//       ② 同一时刻、不同窗口的并排对照图
//       ③ 用 5ms 短窗看「笔尖当时在哪一行」的时间线（客观的笔尖轨迹）
// 用法：node .case-tmp/scope/align.mjs [--wins=10,20,30,50,85] [--out=...]
//noinspection DuplicatedCode
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL, fileURLToPath } from 'node:url';
//noinspection NpmUsedModulesInstalled
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
//noinspection NpmUsedModulesInstalled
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
const str = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const TIMES = [276.320, 276.370, 276.410];
const WINS = str('wins', '10,20,30,50,85').split(',').map(Number);
const OUT = str('out', path.join(root, '.case-tmp', 'scope', 'align.png'));
const DT = 6.25, PW = 1100, PH = 640, PPU = 133, TAU = 0.25;

//noinspection DuplicatedCode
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
const BASE = FX.find((f) => f.id === 'fx1');
const VARKEYS = ['winMs', 'segMs', 'lineW', 'velPow', 'ageMix', 'tauMs', 'glowOn', 'bright', 'slopeRef'];

//noinspection DuplicatedCode
function makeRig(cfg) {
  //noinspection DuplicatedCode
  const program = parseProgram(BASE.source);
  const objState = createObjectState(BASE.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(BASE.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  for (const k of VARKEYS) if (cfg[k] != null) vars[k] = cfg[k];
  //noinspection DuplicatedCode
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
  return { program, objState, env, particles };
}

//noinspection DuplicatedCode
function runTo(rig, target) {
  let t = Math.max(0, target - 1500);
  rig.env.t = t;
  runProcessFrame(rig.program, rig.objState, rig.env);
  while (t < target) {
    t = Math.min(target, t + DT);
    rig.env.t = t;
    runProcessFrame(rig.program, rig.objState, rig.env);
  }
}

//noinspection DuplicatedCode
function render(rig) {
  const cov = new Float32Array(PW * PH);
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
    const a = Math.min(1, p.color[3]);
    if (a <= 0) continue;
    const x0 = Math.max(0, Math.floor(cx - rw)), x1 = Math.min(PW - 1, Math.ceil(cx + rw));
    const y0 = Math.max(0, Math.floor(cy - rh)), y1 = Math.min(PH - 1, Math.ceil(cy + rh));
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const lx = dx * ca - dy * sa;
        if (lx < -hw || lx > hw) continue;
        const ly = -(dx * sa + dy * ca);
        if (ly < -hh || ly > hh) continue;
        const i = y * PW + x;
        cov[i] = cov[i] + a * (1 - cov[i]);
      }
    }
  }
  return cov;
}

// 行带：把三行字按纵向墨水剖面切出来（找三段连通的峰）
function rowBands(cov) {
  const prof = new Float64Array(PH);
  for (let y = 0; y < PH; y++) { let s = 0; for (let x = 0; x < PW; x++) s += cov[y * PW + x] >= TAU ? 1 : 0; prof[y] = s; }
  const mx = Math.max(...prof);
  const thr = mx * 0.12;
  const runs = [];
  let y = 0;
  while (y < PH) {
    if (prof[y] > thr) {
      let b = y; while (y < PH && prof[y] > thr) y++;
      runs.push([b, y - 1, prof.slice(b, y).reduce((s, v) => s + v, 0)]);
    } else y++;
  }
  runs.sort((a, b) => b[2] - a[2]);
  return runs.slice(0, 3).map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
}

function rowShares(cov, bands) {
  const tot = bands.map(() => 0);
  let all = 0;
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const v = cov[y * PW + x];
      if (v < TAU) continue;
      all += v;
      for (let i = 0; i < bands.length; i++) if (y >= bands[i][0] && y <= bands[i][1]) tot[i] += v;
    }
  }
  return { shares: tot.map((v) => (all > 0 ? v / all : 0)), tot };
}

// 行带用最大窗口那一档定（内容最全）
console.log('三行字的行带在每一帧里会因为 AC 耦合（减窗口均值）整体上下平移，所以每帧各自重算行带，'
  + '只按「自上而下第几行」比较。');

// 笔尖：最新写进去的那一段的中点，就是笔尖此刻的位置（客观轨迹，不受窗口影响）
function penTip(rig) {
  const g = (k) => rig.objState.globals.get(k);
  const segs = g('segs'), wn = g('wn');
  if (!segs) return null;
  const k = ((wn - 2) % segs + segs) % segs;
  const p = rig.particles[k];
  const vs = rig.env.view.scale, vo = rig.env.view.offset;
  return {
    x: PW / 2 + (p.pos[0] * vs + vo[0]) * PPU,
    y: PH / 2 - (p.pos[1] * vs + vo[1]) * PPU,
  };
}

console.log('\n① 笔尖位置时间线（每 6.25ms 一帧；y 越小越靠上。行号按「上/中/下」三带的绝对像素判断）');
const GLOBAL_BANDS = [[144, 199], [359, 414], [465, 523]];
{
  const rig = makeRig({ winMs: 10 });
  rig.env.t = Math.max(0, TIMES[0] * 1000 - 1200);
  runProcessFrame(rig.program, rig.objState, rig.env);
  let t = rig.env.t;
  const rows = [];
  while (t < TIMES[2] * 1000 + 120) {
    t = t + DT;
    rig.env.t = t;
    runProcessFrame(rig.program, rig.objState, rig.env);
    if (t >= TIMES[0] * 1000 - 90 && t <= TIMES[2] * 1000 + 90) {
      const tip = penTip(rig);
      if (tip) rows.push({ t, ...tip, dc: rig.env.view.offset[1] });
    }
  }
  for (const r of rows) {
    const bi = GLOBAL_BANDS.findIndex((b) => r.y >= b[0] - 24 && r.y <= b[1] + 24);
    const mark = TIMES.some((x) => Math.abs(x * 1000 - r.t) < 4) ? ' ◀ 对照帧' : '';
    console.log(`   t=${(r.t / 1000).toFixed(3)}s  笔尖 x=${r.x.toFixed(0).padStart(4)}px y=${r.y.toFixed(0).padStart(3)}px`
      + `  AC偏移 ${r.dc.toFixed(3)}  ${bi >= 0 ? ['上', '中', '下'][bi] + '行' : '行间'}${mark}`);
  }
}

// ② 每个（时刻 × 窗口）的亮部行分布（行带逐帧重算）
console.log('\n② 各窗口下「亮部落在哪一行」（墨水量占比，行序自上而下；空白 = 那一档只认出一行）');
const table = [];
for (const T of TIMES) {
  const line = [];
  for (const w of WINS) {
    const rig = makeRig({ winMs: w });
    runTo(rig, T * 1000);
    const cov = render(rig);
    const bands = rowBands(cov);
    const { shares } = rowShares(cov, bands);
    // bands 是按 y 排序的，所以下标就是「自上而下第几行」；只认出一行时其余补 0
    const s3 = [0, 0, 0];
    for (let i = 0; i < bands.length && i < 3; i++) s3[i] = shares[i] || 0;
    line.push({ w, s3, n: bands.length });
    table.push({ T, w, cov, bands });
  }
  console.log(`   t=${T.toFixed(3)}s  ` + line.map((l) => `[${String(l.w).padStart(2)}ms]${l.n < 3 ? '*' : ' '}`
    + l.s3.map((s) => (s * 100).toFixed(0).padStart(3) + '%').join('/')).join('  '));
}
console.log('   （* = 那一档只认出 1~2 行，说明亮部只盖住了一部分字）');

// 拼图输出统一缩一半（原尺寸的 PNG 太大，读图工具吃不消；这是纯展示用）
//noinspection DuplicatedCode
function down2(buf, w, h) {
  const ow = w >> 1, oh = h >> 1;
  const o = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const si = ((y * 2) * w + x * 2) * 4, di = (y * ow + x) * 4;
      for (let c = 0; c < 3; c++) o[di + c] = (buf[si + c] + buf[si + 4 + c] + buf[si + w * 4 + c] + buf[si + w * 4 + 4 + c]) >> 2;
      o[di + 3] = 255;
    }
  }
  return { buf: o, w: ow, h: oh };
}

// ③ 拼图：列 = 全部窗口档，行 = 三个对照时刻
const sel = table;
const COLS = WINS.length, ROWS = TIMES.length;
//noinspection DuplicatedCode
const W = PW * COLS, H = PH * ROWS;
const out = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) { out[i * 4] = 6; out[i * 4 + 1] = 12; out[i * 4 + 2] = 9; out[i * 4 + 3] = 255; }
for (const cell of sel) {
  const ci = WINS.indexOf(cell.w), ri = TIMES.indexOf(cell.T);
  const buf = new Uint8Array(PW * PH * 4);
  //noinspection DuplicatedCode
  for (let i = 0; i < cell.cov.length; i++) {
    const v = Math.min(1, cell.cov[i]);
    buf[i * 4] = Math.round(30 * v); buf[i * 4 + 1] = Math.round(255 * v); buf[i * 4 + 2] = Math.round(110 * v); buf[i * 4 + 3] = 255;
  }
  for (let y = 0; y < PH; y++) out.set(buf.subarray(y * PW * 4, (y + 1) * PW * 4), ((ri * PH + y) * W + ci * PW) * 4);
}
const d3 = down2(out, W, H);
fs.writeFileSync(OUT, encodePNG(d3.buf, d3.w, d3.h));
console.log(`\n③ ${OUT} ${d3.w}×${d3.h}（原尺寸 ${W}×${H} 缩一半；列 = 窗口 ${WINS.join('/')}ms，行 = 时刻 ${TIMES.join('/')}s）`);

// ④ 短片：第一档窗口在 276.25~276.46 之间每 20ms 一帧，看「亮部在字上怎么移动」
const FSTART = Number(str('fstart', '276.25')), FSTEP = Number(str('fstep', '0.02')), FN = Number(str('fn', '11'));
const FWIN = Number(str('filmwin', String(WINS[0])));
const fRig = makeRig({ winMs: FWIN });
fRig.env.t = FSTART * 1000 - 1200;
runProcessFrame(fRig.program, fRig.objState, fRig.env);
let ft = fRig.env.t;
const shots = [];
for (let k = 0; k < FN; k++) {
  const target = (FSTART + k * FSTEP) * 1000;
  while (ft < target) { ft = Math.min(target, ft + DT); fRig.env.t = ft; runProcessFrame(fRig.program, fRig.objState, fRig.env); }
  shots.push({ t: target, cov: render(fRig) });
}
const FCOLS = 4, FROWS = Math.ceil(FN / FCOLS);
const FW = PW * FCOLS, FH = PH * FROWS;
const fout = new Uint8Array(FW * FH * 4);
for (let i = 0; i < FW * FH; i++) { fout[i * 4] = 6; fout[i * 4 + 1] = 12; fout[i * 4 + 2] = 9; fout[i * 4 + 3] = 255; }
shots.forEach((s, i) => {
  const ox = (i % FCOLS) * PW, oy = Math.floor(i / FCOLS) * PH;
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const v = Math.min(1, s.cov[y * PW + x]);
      const o = ((oy + y) * FW + ox + x) * 4;
      fout[o] = Math.round(30 * v); fout[o + 1] = Math.round(255 * v); fout[o + 2] = Math.round(110 * v); fout[o + 3] = 255;
    }
  }
});
const FOUT = str('fout', path.join(root, '.case-tmp', 'scope', 'align-film.png'));
const d4 = down2(fout, FW, FH);
fs.writeFileSync(FOUT, encodePNG(d4.buf, d4.w, d4.h));
console.log(`④ ${FOUT} ${d4.w}×${d4.h}（原尺寸 ${FW}×${FH} 缩一半；${FWIN}ms 档，${(FSTART * 1000).toFixed(0)}ms 起每 ${(FSTEP * 1000).toFixed(0)}ms 一帧：`
  + shots.map((s) => (s.t / 1000).toFixed(3)).join(' / ') + '）');
process.exit(0);
