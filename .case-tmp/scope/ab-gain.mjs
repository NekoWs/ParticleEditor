// 对照：同一时刻，用「现行 autoGain 的逐帧增益序列」vs「固定增益」逐帧累积渲染，
// 看粗带/斜条纹是否消失。这是判定假设 1 的直接实验。
//
// 为什么要逐帧累积：原片那种「一条细线 + 中心略亮 + 柔和辉光」是**磷光余辉**的像 ——
// 屏幕上叠的是一段时间内所有扫过的迹线。所以单帧快照没有意义，要把一帧一帧画上去、
// 每帧再按余辉衰减一点。这里用 τ = 3 帧的指数衰减（比物理余辉短，只为了看清「同一张图被
// 不同缩放叠了多少遍」这一件事；趋势与真实余辉一致）。
//
// 三种模式：
//   ① 现行 autoGain：脚本自己每几帧更新 viewScale（值在 10.8~16 之间跳）；
//   ② 固定增益 g：每帧把 viewScale 钉死成 g（直流仍按脚本均值折算，图形仍居中）；
//   ③ 现行 autoGain + 短窗：把 winMax 压到 --win= 指定的毫秒（配合 ①）。
//
// 用法：node .case-tmp/scope/ab-gain.mjs <时刻秒,...> [--gains=16,12,8,6.3] [--tau=3] [--win=130]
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
const TIMES = (positional[0] || '2,5,8').split(',').map(Number).map((s) => s * 1000);
const GAINS = ((args.find((a) => a.startsWith('--gains=')) || '').slice(8) || '16,12,8,6.3').split(',').map(Number);
const TAU = Number((args.find((a) => a.startsWith('--tau=')) || '').slice(6)) || 3;
const OUT = (args.find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(root, '.case-tmp', 'scope', 'ab-gain.png');
// --win=毫秒：同时压窗口（假设 2 的对照）。不给就用脚本自己的 winMax。
const WIN_OVERRIDE = Number((args.find((a) => a.startsWith('--win=')) || '').slice(6)) || 0;
const VAR_OVERRIDES = Object.fromEntries(args.filter((a) => a.startsWith('--var='))
  .map((a) => { const [k, v] = a.slice(6).split(':'); return [k, Number(v)]; }));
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
console.log(`音频 ${asset.name}: ${wav.channels}ch ${wav.rate}Hz  余辉 τ=${TAU} 帧  ` +
  (WIN_OVERRIDE ? `窗口强制 ${WIN_OVERRIDE}ms` : '窗口用脚本 winMax'));

function makeFx(def) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  Object.assign(vars, VAR_OVERRIDES);
  if (WIN_OVERRIDE) { vars.winMax = WIN_OVERRIDE; vars.winFallback = WIN_OVERRIDE; }
  vars.autoGain = 0;                     // 量程由外部统一控制（要么钉死=固定量程，要么本实验里就是钉死）
  vars.gain = 16;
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

const base0 = FX.find((f) => f.id === 'fx1');
// --forcewin=毫秒：强制固定窗口，跳过「找周期取整数倍」那条路。
// 脚本里 win 由 PICK 块算出（有周期就取 reps×周期，最大 winMax；没周期才用 winFallback），
// 所以只改 winMax 是无效的（实测窗仍是 108.9ms），这里直接把赋值那段换掉。
const base = (() => {
  if (!WIN_OVERRIDE) return base0;
  const from = '    let win = winFallback';
  const to = '    dim = 1.0';
  const a = base0.source.indexOf(from), b = base0.source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('找不到 PICK 里的窗口赋值段');
  const patched = base0.source.slice(0, a)
    + `    let win = ${WIN_OVERRIDE}\n    reps = 1\n`
    + base0.source.slice(b);
  return { ...base0, source: patched };
})();
// 余辉累积缓冲（线性光强相加，最后做一次色调映射）
const acc = new Float32Array(PW * PH);

// 一帧的墨写进累积缓冲：四边形按 rotation 摆（与 preview.mjs 同一套画法）
function inkFrame(rig, weight) {
  const vs = rig.env.view.scale, vo = rig.env.view.offset;
  const CX = PW / 2, CY = PH / 2;
  let drawn = 0;
  for (const p of rig.particles) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0]) continue;
    drawn++;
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
  return drawn;
}

// 跑到目标时刻，途中每帧：先衰减余辉，再画这一帧
function runAccum(targetMs, pin) {
  const rig = makeFx(base);
  const { program, objState, env } = rig;
  const decay = Math.exp(-1 / TAU);
  acc.fill(0);
  let t = 0;
  env.t = 0;
  runProcessFrame(program, objState, env);
  if (pin != null) pinView(env, pin);
  let drawn = 0, win = 0, frames = 0;
  while (t < targetMs) {
    t = Math.min(targetMs, t + DT);
    env.t = t;
    runProcessFrame(program, objState, env);
    if (pin != null) pinView(env, pin);
    for (let i = 0; i < acc.length; i++) acc[i] *= decay;
    drawn = inkFrame(rig, 1);
    win = objState.globals.get('stp') * rig.vars.segs;
    frames++;
  }
  return { rig, vs: env.view.scale, vo: env.view.offset.slice(), win, drawn, frames };
}

// 固定增益：保留脚本算出来的直流（除以动态增益还原成采样单位，再乘固定增益），图形仍居中
function pinView(env, g) {
  const cur = env.view.scale;
  const ox = env.view.offset[0] / Math.max(1e-9, cur);
  const oy = env.view.offset[1] / Math.max(1e-9, cur);
  env.view.scale = g;
  env.view.offset[0] = ox * g;
  env.view.offset[1] = oy * g;
}

// 磷光绿：累积强度做对数压缩（线性/开方都会因为叠加太多而过曝成一片白），底色纯黑（原片底色是纯黑）
function toPng() {
  const b = new Uint8Array(PW * PH * 4);
  let mx = 1e-6;
  for (let i = 0; i < acc.length; i++) if (acc[i] > mx) mx = acc[i];
  const lg = Math.log1p(1000);
  for (let i = 0; i < acc.length; i++) {
    const v = acc[i];
    if (v <= 0) { b[i * 4] = 0; b[i * 4 + 1] = 0; b[i * 4 + 2] = 0; b[i * 4 + 3] = 255; continue; }
    const g = Math.min(1, Math.log1p(v / mx * 1000) / lg);
    b[i * 4] = Math.min(255, 25 + 90 * g);
    b[i * 4 + 1] = Math.min(255, 35 + 220 * g);
    b[i * 4 + 2] = Math.min(255, 25 + 120 * g);
    b[i * 4 + 3] = 255;
  }
  return b;
}

const panels = [];
for (const t of TIMES) {
  const cur = runAccum(t, null);
  const diag = (() => {
    let mx = 0, nz = 0;
    for (let i = 0; i < acc.length; i++) { if (acc[i] > mx) mx = acc[i]; if (acc[i] > 0) nz++; }
    const p0 = cur.rig.particles.find((p) => (Array.isArray(p.scale) ? p.scale[0] : p.scale));
    return { max: mx, nz, col: p0 ? JSON.stringify(p0.color) + ' glow=' + p0.glow : 'none' };
  })();
  panels.push(toPng());
  console.log(`t=${t / 1000}s 现行 autoGain : viewScale=${cur.vs.toFixed(3)} win=${cur.win.toFixed(1)}ms 末帧 ${cur.drawn} 段` +
    `  [诊断] 累积峰值 ${diag.max.toFixed(4)} 非零像素 ${diag.nz}  首段色 ${diag.col}`);
  for (const g of GAINS) {
    const f = runAccum(t, g);
    panels.push(toPng());
    console.log(`t=${t / 1000}s 固定增益 ${String(g).padEnd(5)}: viewScale=${f.vs.toFixed(3)} win=${f.win.toFixed(1)}ms 末帧 ${f.drawn} 段`);
  }
}
const COLS = 1 + GAINS.length;
const W = PW * COLS, H = PH * Math.ceil(panels.length / COLS);
const out = new Uint8Array(W * H * 4).fill(255);
panels.forEach((p, i) => {
  const ox = (i % COLS) * PW, oy = Math.floor(i / COLS) * PH;
  for (let y = 0; y < PH; y++) out.set(p.subarray(y * PW * 4, (y + 1) * PW * 4), ((oy + y) * W + ox) * 4);
});
fs.writeFileSync(OUT, encodePNG(out, W, H));
console.log(`→ ${OUT} ${W}×${H}（列：现行 autoGain | 固定 ${GAINS.join(' / ')}；行：${TIMES.map((x) => x / 1000 + 's').join(', ')}）`);
