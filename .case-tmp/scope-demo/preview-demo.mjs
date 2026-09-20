// 演示工程的离线渲染：跑函数对象脚本，自己栅格化成 PNG 面板。
// 音频来自节选 WAV 或已烘焙的 .pdraw；函数对象定义永远读 fx-demo.mjs（改脚本不用重新烘焙）。
//
// 用法：
//   node .case-tmp/scope-demo/preview-demo.mjs <out.png> --at=2000 --tau=5,15,30,60,120
//       每个 τ 一张面板（同一时刻、同一几何分辨率，只改 τ），竖着叠成一张图。
//   node .case-tmp/scope-demo/preview-demo.mjs <out.png> --at=20000 --ab
//       两张面板：指数余辉 vs 等权帧积分（同一时刻）。
//   node .case-tmp/scope-demo/preview-demo.mjs <out.png> --at=2000,20000 --vs
//       成品工程 vs 本演示：每个时刻两张面板（上=成品，下=演示）。
//   其它：--beam=exp|frame|grid 只画一条束；--at 可以是逗号列表（同一张图里多时刻）。
//         --var=名字:值 / --var=fx1.名字:值 覆盖面板变量；--cap=段数上限（默认放开）。
//         --blend=over|add 混合方式（over = 编辑器视口里非发光粒子的画法，默认）。
//         --wav= / --pdraw= 音频来源；--fx= 函数对象定义模块；--vs 时用 --pdraw2= / --fx2= 指定成品那份。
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

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const OUT = positional[0] || path.join(root, '.case-tmp', 'scope-demo', 'preview.png');
const num = (name, def) => {
  const hit = args.find((a) => a.startsWith('--' + name + '='));
  return hit ? Number(hit.slice(name.length + 3)) : def;
};
const str = (name, def) => {
  const hit = args.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};
const ATS = String(str('at', '20000')).split(',').map(Number);
const TAUS = String(str('tau', '')).split(',').filter((s) => s.length > 0).map(Number);
const BEAM = str('beam', 'exp');           // exp | frame | grid
const AB = args.includes('--ab');
const VS = args.includes('--vs');
const PRESETS_ARG = String(str('preset', '')).split(',').filter((s) => s.length > 0);
const WARM_MS = num('warm', 2600);         // 预热：够把环补满（首帧起分 64 帧补）
const DT = num('dt', 6.25);                // 160fps

// —— 音频：默认读节选 WAV；给了 --pdraw 就从工程容器的音频条目读 ——
const AUDIO_NAME = 'Primer';
function loadAudio(pdrawPath, wavPath, id) {
  let bytes, durMs = 0;
  if (pdrawPath) {
    const unpacked = unpackProject(new Uint8Array(fs.readFileSync(pdrawPath)));
    const a0 = (unpacked.doc.audios || []).find((x) => x.name === AUDIO_NAME);
    if (!a0) throw new Error('工程里没有音频对象 ' + AUDIO_NAME);
    bytes = unpacked.audio.get(a0.id);
    durMs = a0.durMs;
  } else {
    bytes = new Uint8Array(fs.readFileSync(wavPath));
  }
  const wav = parseWav(bytes);
  setAssetWavPcm(id, bytes, wav);
  return {
    id, wav,
    asset: {
      id, name: AUDIO_NAME, fmt: 'wav', st: 0, durMs: durMs || (wav.frames / wav.rate) * 1000,
      hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [],
      rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null, channels: wav.channels,
    },
  };
}

// —— 变量覆盖：--var=名字:值 覆盖所有对象；--var=fx1.名字:值 只覆盖一个 ——
const OVERRIDES = args.filter((a) => a.startsWith('--var=')).map((a) => a.slice(6));
function varsFor(def, extra) {
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = (v && typeof v === 'object') ? v.b : v;
  for (const o of OVERRIDES) {
    const i = o.indexOf(':');
    const k = o.slice(0, i), v = Number(o.slice(i + 1));
    const [id, name] = k.includes('.') ? k.split('.') : [null, k];
    if (id && def.id !== id) continue;
    if (name in vars) vars[name] = v;
  }
  for (const [k, v] of Object.entries(extra || {})) vars[k] = v;
  return vars;
}

// —— 跑脚本 ——
//noinspection DuplicatedCode —— 这套最小 fx 运行环境与成品工程的预览工具同构，刻意保持一致
function makeFx(def, vars, audio) {
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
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
    get: () => audioValue(audio.asset, env.t, false, 1),
    fastMath: false, print: () => {},
    view: { scale: 1, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles, name: def.name, vars };
}

// 从 at - WARM 跑到 at（按 160fps 的步长），返回画图用的粒子（带视图变换）
function runTo(def, extraVars, at, label, audio) {
  const vars = varsFor(def, extraVars);
  const r = makeFx(def, vars, audio);
  let t = Math.max(0, at - WARM_MS);
  r.env.t = t;
  runProcessFrame(r.program, r.objState, r.env);
  while (t < at) {
    t = Math.min(at, t + DT);
    r.env.t = t;
    runProcessFrame(r.program, r.objState, r.env);
  }
  const v = r.env.view || { scale: 1, offset: [0, 0, 0] };
  for (const p of r.particles) { p._vs = v.scale; p._vo = v.offset; }
  const sz = (p) => Math.abs(Array.isArray(p.scale) ? p.scale[0] : p.scale);
  const lit = r.particles.filter((p) => sz(p) > 1e-9).length;
  const span = vars.cutExp != null ? (vars.winMs > 0 ? vars.winMs : vars.cutExp * vars.tauMs) : vars.frameMs;
  console.log(`  ${label}: ${r.particles.length} 粒子（画出来的 ${lit}）` +
    (span ? `  窗口 ${Number(span).toFixed(1)}ms  时间步 ${(span / r.particles.length).toFixed(4)}ms` : '') +
    (vars.tauMs != null ? `  τ=${vars.tauMs}ms` : ''));
  return r.particles;
}

// —— 栅格化 ——
// blend=over（默认）：普通 alpha 混合，与编辑器视口里非发光粒子的画法一致（我们的迹线不发光）。
// blend=add：加法混合，旧预览工具（preview.mjs）的约定 —— 密集处会累积到发白。
const PANEL_W = 800, PANEL_H = 460, PPU = PANEL_H / 4.9;   // 屏面 6.6×4.9 世界单位，竖直方向刚好铺满
const BLEND = str('blend', 'over');
//noinspection DuplicatedCode —— 光栅化循环与成品工程的预览工具同构（只是多了 over/add 两种混合）
function paint(ps) {
  const add = BLEND === 'add';
  const b = new Uint8Array(PANEL_W * PANEL_H * 4);
  for (let i = 0; i < PANEL_W * PANEL_H; i++) {
    b[i * 4] = 6; b[i * 4 + 1] = 12; b[i * 4 + 2] = 9; b[i * 4 + 3] = 255;
  }
  const CX = PANEL_W / 2, CY = PANEL_H / 2;
  for (const p of ps) {
    const vs = p._vs == null ? 1 : p._vs;
    const vo = p._vo || null;
    const px = p.pos[0] * vs + (vo ? vo[0] : 0);
    const py = p.pos[1] * vs + (vo ? vo[1] : 0);
    const sx = (Array.isArray(p.scale) ? p.scale[0] : p.scale) * vs;
    const sy = (Array.isArray(p.scale) ? p.scale[1] : p.scale) * vs;
    const hw = Math.max(0.5, Math.abs(sx) * 0.2 * PPU / 2);
    const hh = Math.max(0.5, Math.abs(sy) * 0.2 * PPU / 2);
    const ang = (p.billboard === false && p.rotation) ? p.rotation[2] * Math.PI / 180 : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const cx = CX + px * PPU, cy = CY - py * PPU;
    const rw = Math.abs(hw * ca) + Math.abs(hh * sa);
    const rh = Math.abs(hw * sa) + Math.abs(hh * ca);
    const x0 = Math.max(0, Math.floor(cx - rw)), x1 = Math.min(PANEL_W - 1, Math.ceil(cx + rw));
    const y0 = Math.max(0, Math.floor(cy - rh)), y1 = Math.min(PANEL_H - 1, Math.ceil(cy + rh));
    const r = p.color[0], g = p.color[1], bl = p.color[2], a = p.color[3];
    if (a <= 0) continue;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const lx = dx * ca - dy * sa;
        if (lx < -hw || lx > hw) continue;
        const ly = -(dx * sa + dy * ca);
        if (ly < -hh || ly > hh) continue;
        const i = (y * PANEL_W + x) * 4;
        if (add) {
          b[i] = Math.min(255, b[i] + r * a * 255);
          b[i + 1] = Math.min(255, b[i + 1] + g * a * 255);
          b[i + 2] = Math.min(255, b[i + 2] + bl * a * 255);
        } else {
          b[i] = b[i] * (1 - a) + r * a * 255;
          b[i + 1] = b[i + 1] * (1 - a) + g * a * 255;
          b[i + 2] = b[i + 2] * (1 - a) + bl * a * 255;
        }
      }
    }
  }
  return b;
}

// —— 面板清单 ——
const MOD_A = await import(pathToFileURL(str('fx', path.join(root, '.case-tmp', 'scope-demo', 'fx-demo.mjs'))).href);
const AUD_A = loadAudio(str('pdraw', ''), str('wav', path.join(root, '.case-tmp', 'scope-demo', 'sections', 'excerpt-55s-192k.wav')), 'audA');
console.log(`A（本演示）：${AUD_A.wav.channels}ch ${AUD_A.wav.rate}Hz ${(AUD_A.asset.durMs / 1000).toFixed(1)}s`);

let MOD_B = null, AUD_B = null;
if (VS) {
  MOD_B = await import(pathToFileURL(str('fx2', path.join(root, '.case-tmp', 'scope', 'fx.mjs'))).href);
  const PDRAW2 = str('pdraw2', path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw'));
  AUD_B = loadAudio(PDRAW2, '', 'audB');
  console.log(`B（成品工程）：${AUD_B.wav.channels}ch ${AUD_B.wav.rate}Hz ${(AUD_B.asset.durMs / 1000).toFixed(1)}s  ${path.basename(PDRAW2)}`);
}

const find = (mod, id) => mod.FX.find((f) => f.id === id);
const panels = [];
// --panels=时刻:预设名,... ：每一栏自己指定时刻和预设（一栏一个组合），用来出「同一时刻不同风格」
// 或「同一风格不同时刻」的对照图。预设名写 - 表示用工程默认变量。
const PANEL_SPECS = String(str('panels', '')).split(',').filter((s) => s.length > 0);
console.log(`时刻 ${PANEL_SPECS.length ? PANEL_SPECS.map((s) => s.split(':')[0]).join(', ') : ATS.join(', ')}ms，预热 ${WARM_MS}ms，混合 ${BLEND}：`);
if (PANEL_SPECS.length) {
  for (const spec of PANEL_SPECS) {
    const [tStr, pName] = spec.split(':');
    const at = Number(tStr);
    const extra = pName && pName !== '-' ? MOD_A.presetOf(pName) : {};
    if (!extra) throw new Error('没有这个预设：' + pName);
    panels.push(paint(runTo(find(MOD_A, 'fx1'), extra, at, `${pName || '默认'}@${at}ms`, AUD_A)));
  }
  const H0 = PANEL_H * panels.length;
  const out0 = new Uint8Array(PANEL_W * H0 * 4);
  panels.forEach((p, i) => out0.set(p, i * PANEL_W * PANEL_H * 4));
  fs.writeFileSync(OUT, encodePNG(out0, PANEL_W, H0));
  console.log(`写出 ${OUT}  ${PANEL_W}×${H0}  ${(fs.statSync(OUT).size / 1048576).toFixed(1)}MB`);
  process.exit(0);
}
for (const at of ATS) {
  if (VS) {
    // 成品 vs 演示：演示这边出「原视频档」和「AU 诊断档」两栏，看成品那套「130ms 等权 + 触发对齐」
    // 到底更接近哪一边。
    panels.push(paint(runTo(find(MOD_B, 'fx1'), {}, at, `成品@${at}ms`, AUD_B)));
    panels.push(paint(runTo(find(MOD_A, 'fx1'), MOD_A.presetOf('original'), at, `演示-原视频档@${at}ms`, AUD_A)));
    panels.push(paint(runTo(find(MOD_A, 'fx1'), MOD_A.presetOf('auDiag'), at, `演示-AU诊断档@${at}ms`, AUD_A)));
    continue;
  }
  let tasks;
  if (PRESETS_ARG.length) {
    // 预设档对照：用 fx-demo.mjs 里的 PRESETS 清单（AU 风格 / 真机风格），一次出多栏。
    tasks = PRESETS_ARG.map((name) => {
      const p = MOD_A.presetOf ? MOD_A.presetOf(name) : (MOD_A.PRESETS || {})[name];
      if (!p) throw new Error('没有这个预设：' + name);
      return { def: find(MOD_A, 'fx1'), extra: p, label: `${name} 风格` };
    });
  } else if (TAUS.length) {
    // τ 对照：原视频/真机那一档（指数余辉 + 停留压暗 + AC 耦合）只改 τ；段数上限放开，每档都按完整窗口画。
    const base = MOD_A.presetOf ? MOD_A.presetOf('original') : {};
    tasks = TAUS.map((tau) => ({ def: find(MOD_A, 'fx1'), extra: { ...base, tauMs: tau, segsMax: num('cap', 1e6) }, label: `τ=${tau}ms` }));
  } else if (AB) {
    tasks = [
      { def: find(MOD_A, 'fx1'), extra: MOD_A.presetOf ? MOD_A.presetOf('original') : {}, label: '指数余辉（原视频档）' },
      { def: find(MOD_A, 'fx2'), extra: { on: 1 }, label: '等权帧积分（一帧曝光）' },
    ];
  } else if (BEAM === 'frame') {
    tasks = [{ def: find(MOD_A, 'fx2'), extra: { on: 1 }, label: '等权帧积分' }];
  } else if (BEAM === 'grid') {
    tasks = [{ def: find(MOD_A, 'fx0'), extra: {}, label: '栅格' }];
  } else {
    tasks = [{ def: find(MOD_A, 'fx1'), extra: {}, label: '主光束（AU 档）' }];
  }
  for (const tk of tasks) panels.push(paint(runTo(tk.def, tk.extra, at, tk.label, AUD_A)));
}

const H = PANEL_H * panels.length;
const out = new Uint8Array(PANEL_W * H * 4);
panels.forEach((p, i) => out.set(p, i * PANEL_W * PANEL_H * 4));
fs.writeFileSync(OUT, encodePNG(out, PANEL_W, H));
console.log(`写出 ${OUT}  ${PANEL_W}×${H}  ${(fs.statSync(OUT).size / 1048576).toFixed(1)}MB`);
process.exit(0);
