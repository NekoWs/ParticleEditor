// 毛刺（jaggies / 刺状杂线）量化台：在指定时刻把 fx1 的一帧按「正常 alpha 混合」（编辑器/播放端的
// 画法：同一像素被描多遍会收敛到颜色本身，不会像加法混合那样爆白）渲染成掩膜，算一组指标，
// 并把不同参数的画法拼成对照图。
//
// 判据（都在「亮像素掩膜」上算，阈值 α≥τ；τ 默认 0.25 = 肉眼明显可见的那一档）：
//   ink         有效墨水 = Σα
//   lit         亮像素个数
//   w50/w90     亮像素的局部笔画宽度中位 / p90（到背景的距离变换 ×2，单位 px）
//   comps       8 邻接连通分量数
//   top1        最大连通分量占亮像素的比例 —— 抽稀产生的长弦会把本不相干的地方连起来，这个值会往上跑
//   spur        骨架里「短悬垂枝」（≤6px 的刺）占骨架像素的比例 —— 最直观的毛刺指标
//   jumpInk     几何上是跳跃段（>6× 中位段长）的那些段贡献的墨水占比
// 用法：
//   node .case-tmp/scope/jag.mjs --sweep               # 单因素扫描 + 指标表
//   node .case-tmp/scope/jag.mjs --config=a,b          # 只跑指定几组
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
const num = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? Number(a.slice(k.length + 3)) : d; };
const str = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };

const T = num('t', 276.2) * 1000;
const DT = 6.25;
const PW = 1100, PH = 640, PPU = 133;
const TAU = num('tau', 0.25);
const OUT = str('out', path.join(root, '.case-tmp', 'scope', 'jag.png'));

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
const VKEYS = ['winMs', 'segMs', 'segsMax', 'lineW', 'velPow', 'ageMix', 'tauMs', 'glowOn', 'bright', 'overlap', 'cutExp', 'slopeRef'];

function makeRig(cfg) {
  const program = parseProgram(BASE.source);
  const objState = createObjectState(BASE.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(BASE.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  for (const k of VKEYS) if (cfg[k] != null) vars[k] = cfg[k];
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

// 一帧的墨水。两种混合模式：
//   over = 普通 alpha（编辑器视口里非发光粒子走这条）：同一像素被描多遍会收敛到颜色本身，不会爆白
//   add  = 加法（播放端 glow 层走这条）：密集处会叠到饱和发白、边缘起毛
const BLEND = str('blend', 'over');

// 一帧的墨水：按 src-over 合成（与编辑器视口的 NormalBlending 一致）
function inkFrame(rig) {
  const cov = new Float32Array(PW * PH);
  const vs = rig.env.view.scale, vo = rig.env.view.offset;
  const CX = PW / 2, CY = PH / 2;
  const lens = [];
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
    lens.push({ len: hw * 2, alpha: a, glow: !!p.glow });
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
        if (BLEND === 'add') cov[i] = Math.min(1, cov[i] + a);
        else cov[i] = cov[i] + a * (1 - cov[i]);   // src-over：反复描同一像素收敛到 1，不爆
      }
    }
  }
  return { cov, lens };
}

function distToBackground(lit) {
  const INF = 1e9;
  const d = new Float32Array(PW * PH);
  for (let i = 0; i < d.length; i++) d[i] = lit[i] ? INF : 0;
  const D1 = 1, D2 = Math.SQRT2;
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    const i = y * PW + x; if (!lit[i]) continue;
    let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + D1);
    if (y > 0) v = Math.min(v, d[i - PW] + D1);
    if (x > 0 && y > 0) v = Math.min(v, d[i - PW - 1] + D2);
    if (x < PW - 1 && y > 0) v = Math.min(v, d[i - PW + 1] + D2);
    d[i] = v;
  }
  for (let y = PH - 1; y >= 0; y--) for (let x = PW - 1; x >= 0; x--) {
    const i = y * PW + x; if (!lit[i]) continue;
    let v = d[i];
    if (x < PW - 1) v = Math.min(v, d[i + 1] + D1);
    if (y < PH - 1) v = Math.min(v, d[i + PW] + D1);
    if (x < PW - 1 && y < PH - 1) v = Math.min(v, d[i + PW + 1] + D2);
    if (x > 0 && y < PH - 1) v = Math.min(v, d[i + PW - 1] + D2);
    d[i] = v;
  }
  return d;
}

function components(lit) {
  const lab = new Int32Array(PW * PH).fill(-1);
  const stack = new Int32Array(PW * PH);
  let n = 0; const sizes = [];
  for (let s = 0; s < lit.length; s++) {
    if (!lit[s] || lab[s] >= 0) continue;
    let top = 0; stack[top++] = s; lab[s] = n;
    let size = 0;
    while (top > 0) {
      const i = stack[--top]; size++;
      const x = i % PW, y = (i / PW) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= PW || ny >= PH) continue;
        const j = ny * PW + nx;
        if (lit[j] && lab[j] < 0) { lab[j] = n; stack[top++] = j; }
      }
    }
    sizes.push(size); n++;
  }
  return { n, sizes };
}

function thin(lit) {
  const img = Uint8Array.from(lit);
  const mark = [];
  const P = (x, y) => (x < 0 || y < 0 || x >= PW || y >= PH) ? 0 : img[y * PW + x];
  let changed = true;
  const step = (phase) => {
    mark.length = 0;
    for (let y = 1; y < PH - 1; y++) for (let x = 1; x < PW - 1; x++) {
      if (!img[y * PW + x]) continue;
      const p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1);
      const p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
      const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
      if (B < 2 || B > 6) continue;
      const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
      let A = 0;
      for (let k = 0; k < 8; k++) if (seq[k] === 0 && seq[k + 1] === 1) A++;
      if (A !== 1) continue;
      if (phase === 0) {
        if (p2 * p4 * p6 !== 0) continue;
        if (p4 * p6 * p8 !== 0) continue;
      } else {
        if (p2 * p4 * p8 !== 0) continue;
        if (p2 * p6 * p8 !== 0) continue;
      }
      mark.push(y * PW + x);
    }
    for (const i of mark) img[i] = 0;
    return mark.length > 0;
  };
  while (changed) { const a = step(0); const b = step(1); changed = a || b; }
  return img;
}

function spurRatio(skel) {
  const at = (x, y) => (x < 0 || y < 0 || x >= PW || y >= PH) ? 0 : skel[y * PW + x];
  const nb = (i) => {
    const x = i % PW, y = (i / PW) | 0;
    let c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      c += at(x + dx, y + dy);
    }
    return c;
  };
  let skelPx = 0, spurPx = 0;
  const seen = new Uint8Array(PW * PH);
  for (let i = 0; i < skel.length; i++) {
    if (!skel[i]) continue;
    skelPx++;
    if (nb(i) !== 1) continue;
    let cur = i, prev = -1, len = 0;
    for (;;) {
      const x = cur % PW, y = (cur / PW) | 0;
      let next = -1, forks = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= PW || ny >= PH) continue;
        const j = ny * PW + nx;
        if (!skel[j] || j === prev) continue;
        if (nb(j) >= 3) forks++;
        if (next < 0) next = j;
      }
      len++;
      if (forks > 0 || len > 6) break;
      if (next < 0) break;
      if (seen[next] && nb(next) === 1) break;
      seen[next] = 1;
      prev = cur; cur = next;
    }
    if (len <= 6) spurPx += len;
  }
  return skelPx > 0 ? spurPx / skelPx : 0;
}

function maskOf(cov, tau) {
  const lit = new Uint8Array(PW * PH);
  let n = 0;
  for (let i = 0; i < cov.length; i++) if (cov[i] >= tau) { lit[i] = 1; n++; }
  return { lit, n };
}

function metrics(cov, lens) {
  const { lit, n: litN } = maskOf(cov, TAU);
  let ink = 0;
  for (let i = 0; i < cov.length; i++) ink += cov[i];
  if (!litN) return { ink, litN, w50: 0, w90: 0, comps: 0, top1: 0, spur: 0, jumpInk: 0, lit };
  const d = distToBackground(lit);
  const ws = [];
  for (let i = 0; i < lit.length; i++) if (lit[i]) ws.push(d[i] * 2 + 1);
  ws.sort((a, b) => a - b);
  const q = (p) => ws[Math.min(ws.length - 1, Math.floor(ws.length * p))];
  const cmp = components(lit);
  cmp.sizes.sort((a, b) => b - a);
  const ls = lens.map((x) => x.len).sort((a, b) => a - b);
  const medLen = ls.length ? ls[ls.length >> 1] : 0;
  let allInk = 0, jumpInk = 0;
  for (const x of lens) { const v = x.len * x.alpha; allInk += v; if (x.len > 6 * medLen) jumpInk += v; }
  return {
    ink, litN, w50: q(0.5), w90: q(0.9), comps: cmp.n, top1: cmp.sizes[0] / litN,
    spur: spurRatio(thin(lit)), jumpInk: allInk > 0 ? jumpInk / allInk : 0, lit,
  };
}

function iou(a, b) {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ? 1 : 0, y = b[i] ? 1 : 0;
    if (x && y) inter++;
    if (x || y) uni++;
  }
  return uni > 0 ? inter / uni : 0;
}

const SWEEP = args.includes('--sweep');
let configs;
const named = str('config', '');
if (named) {
  configs = named.split(';').map((n) => {
    const i = n.indexOf(':');
    const name = i < 0 ? n : n.slice(0, i);
    const body = i < 0 ? '{}' : n.slice(i + 1);
    return [name, JSON.parse(body.startsWith('{') ? body : '{' + body + '}')];
  });
} else if (SWEEP) {
  configs = [];
  const add = (n, o) => configs.push([n, o]);
  // ① 抽稀程度：指数余辉要逐帧重写每段颜色，段数就是钱；一段占几个采样决定了成本与几何
  for (const g of [1, 2, 3, 4, 6]) add(`隔${g}个采样`, { segMs: 0.0052083333 * g });
  // ② 线宽
  for (const w of [0.004, 0.006, 0.008, 0.012]) add(`lineW=${w}`, { lineW: w });
  // ③ 速度压暗
  for (const v of [0, 0.5, 1, 2]) add(`velPow=${v}`, { velPow: v });
  // ④ glow（离线预览里只改亮度权重，真正的加法饱和看 --blend=add）
  add('glow关', { glowOn: 0 });
  // ⑤ 每段亮度整体压低（对抗加法饱和）
  for (const b of [0.12, 0.2]) add(`bright=${b}`, { bright: b });
} else {
  configs = [['默认(原片)', {}], ['AU档', { velPow: 0, ageMix: 0, winMs: 20 }],
    ['真机档τ20', { tauMs: 20 }], ['不抽稀', { segMs: 0.0052083333 }]];
}

const results = [];
const panels = [];
for (const [name, cfg] of configs) {
  const rig = makeRig(cfg);
  runTo(rig, T);
  const { cov, lens } = inkFrame(rig);
  const m = metrics(cov, lens);
  results.push({ name, cfg, m, cov });
  const buf = new Uint8Array(PW * PH * 4);
  for (let i = 0; i < cov.length; i++) {
    const v = Math.min(1, cov[i]);
    buf[i * 4] = Math.round(30 * v); buf[i * 4 + 1] = Math.round(255 * v); buf[i * 4 + 2] = Math.round(110 * v); buf[i * 4 + 3] = 255;
  }
  panels.push({ name, buf, m });
  console.log(`${name.padEnd(14)} α阈值${TAU}  墨水 ${m.ink.toFixed(0).padStart(7)}  亮像素 ${String(m.litN).padStart(7)}`
    + `  宽中位 ${m.w50.toFixed(1)}px p90 ${m.w90.toFixed(1)}px  分量 ${String(m.comps).padStart(4)}`
    + `  最大分量 ${(m.top1 * 100).toFixed(1)}%  刺占比 ${(m.spur * 100).toFixed(1)}%  跳跃墨水 ${(m.jumpInk * 100).toFixed(1)}%`);
}

// 与「不抽稀」基准（segMs = 1/192k）比 IoU：越接近 1 = 几何越接近真实笔迹
const gt = results.find((r) => Math.abs((r.cfg.segMs == null ? 0.0052083333 : r.cfg.segMs) - 0.0052083333) < 1e-9);
if (gt && gt.m.lit) {
  console.log('\n与「每采样一段」(samples=16384, segMs=1/192k) 的重合度：');
  for (const r of results) console.log(`   ${r.name.padEnd(14)} IoU ${(iou(r.m.lit, gt.m.lit) * 100).toFixed(1)}%`);
}

const COLS = Math.min(3, panels.length);
const ROWS = Math.ceil(panels.length / COLS);
const W = PW * COLS, H = PH * ROWS;
const out = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) { out[i * 4] = 6; out[i * 4 + 1] = 12; out[i * 4 + 2] = 9; out[i * 4 + 3] = 255; }
panels.forEach((p, i) => {
  const ox = (i % COLS) * PW, oy = Math.floor(i / COLS) * PH;
  for (let y = 0; y < PH; y++) out.set(p.buf.subarray(y * PW * 4, (y + 1) * PW * 4), ((oy + y) * W + ox) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`\n→ ${OUT} ${W}×${H}（${COLS} 列，顺序：${panels.map((p) => p.name).join(' / ')}）`);
process.exit(0);
