// 三处时刻（前段竖线 2s / 中段图形 20s / 片尾署名 276s）改前改后对照。
// 改前 = 打包前存下来的 .case-tmp/scope/before.pdraw 里那份脚本；改后 = 现在的 fx.mjs。
// 两边用**同一个画笔**渲染（保证差别只来自脚本），默认按普通 alpha（编辑器视口里非发光粒子的画法）
// 合成，--blend=add 时按加法（播放端 glow 层）。
// 用法：node .case-tmp/scope/cmp.mjs [--times=2,20,276.2] [--blend=over|add] [--out=...] [--preset=film]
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
const MOD = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);
const { AUDIO_NAME } = MOD;

const args = process.argv.slice(2);
const str = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const TIMES = str('times', '2,20,276.2').split(',').map(Number);
const BLEND = str('blend', 'over');
const PRESET = str('preset', '');
const OUT = str('out', path.join(root, '.case-tmp', 'scope', 'cmp-3.png'));
const DT = 6.25, PW = 1100, PH = 640, PPU = 133;

const before = unpackProject(new Uint8Array(fs.readFileSync(path.join(root, '.case-tmp', 'scope', 'before.pdraw'))));
const after = unpackProject(new Uint8Array(fs.readFileSync(path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw'))));
const a0 = (after.doc.audios || []).find((x) => x.name === AUDIO_NAME);
const wavBytes = after.audio.get(a0.id);
const wav = parseWav(wavBytes);
setAssetWavPcm(a0.id, wavBytes, wav);
const asset = {
  id: a0.id, name: a0.name, fmt: a0.fmt, st: a0.st || 0, durMs: a0.durMs, hopCount: a0.hopCount,
  bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null, channels: wav.channels,
};

// 从工程文档取一份函数对象定义，vars 里的 {b,kf} 摊成纯数值；可再叠一层预设覆盖
function defsFrom(doc, preset) {
  return (doc.f || []).map((f) => ({
    id: f.id, seed: f.seed | 0, name: f.name, source: f.source,
    vars: Object.fromEntries(Object.entries(f.vars || {}).map(([k, v]) => [k, (v && typeof v === 'object') ? v.b : v])),
  })).map((d) => ({ ...d, vars: { ...d.vars, ...(preset && d.id === 'fx1' ? preset : {}) } }));
}

function run(defs, T) {
  const rigs = defs.map((def) => {
    const program = parseProgram(def.source);
    const objState = createObjectState(def.seed);
    const particles = [];
    const vars = { ...def.vars };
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
  });
  let t = Math.max(0, T * 1000 - 1500);
  for (const r of rigs) { r.env.t = t; runProcessFrame(r.program, r.objState, r.env); }
  while (t < T * 1000) {
    t = Math.min(T * 1000, t + DT);
    for (const r of rigs) { r.env.t = t; runProcessFrame(r.program, r.objState, r.env); }
  }
  return rigs.flatMap((r) => r.particles.map((p) => ({ p, env: r.env })));
}

function paint(items) {
  const cov = new Float32Array(PW * PH).fill(0);
  const CX = PW / 2, CY = PH / 2;
  for (const { p, env } of items) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0]) continue;
    const vs = env.view.scale, vo = env.view.offset;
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
        cov[i] = BLEND === 'add' ? Math.min(1, cov[i] + a) : cov[i] + a * (1 - cov[i]);
      }
    }
  }
  const buf = new Uint8Array(PW * PH * 4);
  for (let i = 0; i < cov.length; i++) {
    const v = Math.min(1, cov[i]);
    buf[i * 4] = Math.round(30 * v); buf[i * 4 + 1] = Math.round(255 * v); buf[i * 4 + 2] = Math.round(110 * v); buf[i * 4 + 3] = 255;
  }
  return buf;
}

const pre = PRESET && MOD.PRESETS[PRESET] ? MOD.PRESETS[PRESET] : null;
const defsBefore = defsFrom(before.doc, null);
const defsAfter = MOD.FX.map((f) => ({ id: f.id, seed: f.seed | 0, name: f.name, source: f.source, vars: { ...f.vars } }))
  .map((d) => ({ ...d, vars: { ...d.vars, ...(pre && d.id === 'fx1' ? pre : {}) } }));

const W = PW * 2, H = PH * TIMES.length;
const out = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) { out[i * 4] = 6; out[i * 4 + 1] = 12; out[i * 4 + 2] = 9; out[i * 4 + 3] = 255; }
TIMES.forEach((T, ri) => {
  const bufs = [paint(run(defsBefore, T)), paint(run(defsAfter, T))];
  bufs.forEach((b, ci) => {
    for (let y = 0; y < PH; y++) out.set(b.subarray(y * PW * 4, (y + 1) * PW * 4), ((ri * PH + y) * W + ci * PW) * 4);
  });
  // 顺带报「亮像素 / 有效墨水」，用来确认没把某个时刻画暗了
  const stat = (b) => {
    let lit = 0, ink = 0;
    for (let i = 0; i < PW * PH; i++) { const v = b[i * 4 + 1] / 255; ink += v; if (v > 0.25) lit++; }
    return `亮像素 ${String(lit).padStart(6)} 墨水 ${ink.toFixed(0).padStart(7)}`;
  };
  console.log(`t=${T}s  改前 ${stat(bufs[0])}   |   改后 ${stat(bufs[1])}`);
});

function down2(buf, w, h) {
  const ow = w >> 1, oh = h >> 1;
  const o = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const si = ((y * 2) * w + x * 2) * 4, di = (y * ow + x) * 4;
    for (let c = 0; c < 3; c++) o[di + c] = (buf[si + c] + buf[si + 4 + c] + buf[si + w * 4 + c] + buf[si + w * 4 + 4 + c]) >> 2;
    o[di + 3] = 255;
  }
  return { buf: o, w: ow, h: oh };
}
const d = down2(out, W, H);
fs.writeFileSync(OUT, encodePNG(d.buf, d.w, d.h));
console.log(`→ ${OUT} ${d.w}×${d.h}（混合 ${BLEND}；列 = 改前 / 改后，行 = ${TIMES.join('/')}s）`);
process.exit(0);
