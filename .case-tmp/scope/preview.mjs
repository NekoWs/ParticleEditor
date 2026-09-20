// 示波器工程离线预览：用编辑器脚本运行时跑这四个函数对象，自己栅格化成 PNG。
// 函数对象定义来自 fx.mjs（改脚本不必重新烘焙工程）；音频可以来自已烘焙的 .pdraw，
// 也可以 --fake 用合成信号（2:3 李萨如）先把图形/亮度逻辑验证一遍。
// 用法：node .case-tmp/scope/preview.mjs <out.png> [t1,t2,...] [--fake]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
const { setAssetPcm, setAssetWavPcm } = await import(src('objects/audio-pcm.js'));
const { parseWav } = await import(src('objects/wav-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { encodePNG } = await import(src('export/png.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const FXMOD = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);
const args = process.argv.slice(2);
const FAKE = args.includes('--fake');
const FROM_PDRAW = args.includes('--from-pdraw');
const positional = args.filter((a) => !a.startsWith('--'));
const OUT = positional[0] || path.join(root, '.case-tmp', 'scope', 'preview.png');
const TIMES = (positional[1] || '8000,20000,45000').split(',').map(Number);
const PDRAW = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');

// 定义来自 fx.mjs（调脚本时用）；--from-pdraw 时改读工程文件里真正存着的那份，验证烘焙结果
const FX = FROM_PDRAW
  ? (() => {
    const { doc } = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
    return doc.f.map((f) => ({ ...f, vars: Object.fromEntries(Object.entries(f.vars || {}).map(([k, v]) => [k, v.b])) }));
  })()
  : FXMOD.FX;
const SECTIONS = FXMOD.SECTIONS;

// 调参用：--var=windowMs:300 覆盖所有函数对象的同名变量（也可 --var=fx1.windowMs:300 只改一个）
const OVERRIDES = args.filter((a) => a.startsWith('--var=')).map((a) => a.slice(6));
for (const o of OVERRIDES) {
  const [k, v] = o.split(':');
  const [id, name] = k.includes('.') ? k.split('.') : [null, k];
  for (const def of FX) {
    if (id && def.id !== id) continue;
    if (name in (def.vars || {})) def.vars[name] = Number(v);
  }
}

const PANEL_W = 1100, PANEL_H = 640, PPU = 133;   // PPU 取编辑器视口量级（约 133px/世界单位）   // 面板覆盖世界 x ±6.6 / y ±4.0
const SECTION_MS = 30000;                        // 合成信号时每段的长度

// —— 音频：优先用工程里的真实素材，--fake 时合成 2:3 李萨如 ——
const b64ToU8 = (b64) => (b64 ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0));
const b64ToU16 = (b64) => {
  const b = b64ToU8(b64);
  const o = new Uint16Array(Math.floor(b.length / 2));
  for (let i = 0; i < o.length; i++) o[i] = b[i * 2] | (b[i * 2 + 1] << 8);
  return o;
};
const assets = {};
if (!FAKE) {
  const unpacked = unpackProject(new Uint8Array(fs.readFileSync(PDRAW)));
  const doc = unpacked.doc;
  const AUDIO = unpacked.audio || new Map();
  for (const name of SECTIONS) {
    const a0 = (doc.audios || []).find((x) => x.name === name);
    if (!a0) throw new Error('工程里没有音频对象: ' + name);
    const asset = {
      id: a0.id, name: a0.name, fmt: a0.fmt, st: a0.st || 0, durMs: a0.durMs, hopCount: a0.hopCount,
      bpm: a0.bpm, beatOffsetMs: a0.beatOffsetMs, onsetMax: a0.onsetMax || 1, beats: a0.beats || [],
      rms: b64ToU16(a0.rms), peak: b64ToU16(a0.peak), centroid: b64ToU16(a0.centroid),
      onset: b64ToU8(a0.onset), rolloff: b64ToU8(a0.rolloff), bands: b64ToU8(a0.bands),
    };
    const wavBytes = AUDIO.get(a0.id);
    if (wavBytes && wavBytes.length) {
      const wav = parseWav(wavBytes);
      if (wav) { setAssetWavPcm(a0.id, wavBytes, wav); asset.channels = wav.channels; }
    } else if (a0.data && a0.data.length) {
      asset.channels = 2;   // 老格式（纯 JSON）路径下没解码，只影响这里的预览
    }
    assets[name] = asset;
  }
  console.log('音频就绪:', Object.values(assets).map((a) => `${a.name} ${(a.durMs / 1000).toFixed(1)}s`).join(' | '));
} else {
  const rate = 44100, total = SECTION_MS * SECTIONS.length / 1000;
  const n = Math.round(rate * total);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    // 2:3 李萨如（闭合周期 1/68.75 s）+ 慢速幅度呼吸 + 每 2s 一次的「跳变」检验速度变暗
    const amp = 0.55 + 0.3 * Math.sin(2 * Math.PI * 0.37 * t);
    const jump = (t % 2) < 0.003 ? 0.4 : 0;
    L[i] = amp * Math.sin(2 * Math.PI * 137.5 * t) + jump;
    R[i] = amp * Math.sin(2 * Math.PI * 206.25 * t) - jump;
  }
  SECTIONS.forEach((name, k) => {
    const id = 'fake' + k;
    setAssetPcm(id, [L, R], rate, null);
    assets[name] = {
      id, name, fmt: 'ogg', st: k * SECTION_MS, durMs: SECTION_MS, hopCount: 0,
      bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [], channels: 2,
      rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
    };
  });
  console.log('合成信号:', SECTIONS.join(' | '), `${total}s @ ${rate}Hz`);
}

// —— 跑脚本 ——
function makeFx(def) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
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
    t: 0, st: 0, duration: 0, maxMs: 0, delta: 0, vars, particles, spawn,
    get: (name) => {
      const a = assets[name];
      if (!a) throw new Error('unknown asset ' + name);
      return audioValue(a, env.t, false, 1);
    },
    fastMath: false, print: () => {},
    view: { scale: 1, offset: [0, 0, 0] },   // 函数对象级视图变换（脚本 this.viewScale/this.viewOffset）
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, name: def.name };
}

const rigs = FX.map((def) => {
  const r = makeFx(def);
  console.log(`  ${def.id} ${def.name}: ${r.particles.length} 粒子`);
  return r;
});

function sampleAt(targetMs) {
  const dt = 16.7;
  const from = Math.max(0, targetMs - 400);
  for (const r of rigs) { r.env.t = from; r.env.delta = dt; runProcessFrame(r.program, r.objState, r.env); }
  // 首帧之后看一眼走的是字节码还是回退 AST：回退意味着编辑器里会慢一个量级
  if (targetMs === TIMES[0]) {
    for (const r of rigs) console.log(`  ${r.name}: ${r.program._vmUnsupported ? '⚠ 回退 AST（检查脚本是否超出编译器支持）' : '字节码 VM'}`);
  }
  let t = from;
  while (t < targetMs) {
    t = Math.min(targetMs, t + dt);
    for (const r of rigs) { r.env.t = t; r.env.delta = dt; runProcessFrame(r.program, r.objState, r.env); }
  }
  const all = [];
  // 渲染端会把函数对象的视图变换套在派生粒子上：位置 ×scale + offset、尺寸 ×scale（均匀）。
  // 这里照样套一遍（挂在粒子上，paint 用；每帧覆盖，不累积）。
  for (const r of rigs) {
    const v = r.env.view || { scale: 1, offset: [0, 0, 0] };
    for (const p of r.particles) { p._vs = v.scale; p._vo = v.offset; }
    for (const p of r.particles) all.push(p);
  }
  return all;
}

// 画旋转矩形：线段粒子是「billboard=false + rotation」的四边形，段长/线宽 = scale[0]/[1] × 0.2。
// billboard=true 的粒子（栅格点）rotation 无效，按轴对齐方块画（ang 记 0）。
function paint(ps) {
  const b = new Uint8Array(PANEL_W * PANEL_H * 4);
  for (let i = 0; i < PANEL_W * PANEL_H; i++) {
    b[i * 4] = 6; b[i * 4 + 1] = 12; b[i * 4 + 2] = 9; b[i * 4 + 3] = 255;
  }
  const CX = PANEL_W / 2, CY = PANEL_H / 2;
  const DOTS = process.argv.includes('--dots');   // 诊断：只点中点，不看角度/长度
  for (const p of ps) {
    const vs = p._vs == null ? 1 : p._vs;
    const vo = p._vo || null;
    const px = p.pos[0] * vs + (vo ? vo[0] : 0);
    const py = p.pos[1] * vs + (vo ? vo[1] : 0);
    const sx = (Array.isArray(p.scale) ? p.scale[0] : p.scale) * vs;
    const sy = (Array.isArray(p.scale) ? p.scale[1] : p.scale) * vs;
    const hw = DOTS ? 0.5 : Math.max(0.5, sx * 0.2 * PPU / 2);   // 半段长（像素）
    const hh = DOTS ? 0.5 : Math.max(0.5, sy * 0.2 * PPU / 2);   // 半线宽（像素）
    const ang = (!DOTS && p.billboard === false && p.rotation) ? p.rotation[2] * Math.PI / 180 : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const cx = CX + px * PPU, cy = CY - py * PPU;
    const rw = Math.abs(hw * ca) + Math.abs(hh * sa);   // 旋转矩形的屏幕包围盒半宽/半高
    const rh = Math.abs(hw * sa) + Math.abs(hh * ca);
    const x0 = Math.max(0, Math.floor(cx - rw));
    const x1 = Math.min(PANEL_W - 1, Math.ceil(cx + rw));
    const y0 = Math.max(0, Math.floor(cy - rh));
    const y1 = Math.min(PANEL_H - 1, Math.ceil(cy + rh));
    const boost = p.glow ? 1.35 : 1;
    const r = p.color[0] * boost, g = p.color[1] * boost, bl = p.color[2] * boost, a = p.color[3];
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;                      // 屏幕 y 向下 = 世界 y 的负方向
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        // 反旋到线段本地坐标：世界偏移是 (dx, -dy)/PPU，长度判定与 PPU 无关
        const lx = dx * ca - dy * sa;
        if (lx < -hw || lx > hw) continue;
        const ly = -(dx * sa + dy * ca);
        if (ly < -hh || ly > hh) continue;
        const i = (y * PANEL_W + x) * 4;
        b[i] = Math.min(255, b[i] + r * a * 255);
        b[i + 1] = Math.min(255, b[i + 1] + g * a * 255);
        b[i + 2] = Math.min(255, b[i + 2] + bl * a * 255);
      }
    }
  }
  return b;
}

const panels = TIMES.map((t) => paint(sampleAt(t)));
const H = PANEL_H * panels.length;
const out = new Uint8Array(PANEL_W * H * 4).fill(255);
panels.forEach((p, i) => out.set(p, i * PANEL_W * PANEL_H * 4));
fs.writeFileSync(OUT, encodePNG(out, PANEL_W, H));
console.log('时间点:', TIMES.join(', '), '→', OUT, `${PANEL_W}×${H}`);
process.exit(0);
