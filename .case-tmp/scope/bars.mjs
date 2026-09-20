// 竖条宽度标定台：在成品工程（整曲）开头「竖线左扫」那一段，量出「一帧曝光里竖条有多宽」，
// 再与用户逐帧截图里那根条的宽度对照。
//
// 物理口径：竖条宽度 ≈ 曝光窗口内笔尖在水平方向上的漂移量（+ 线宽）。窗口越长条越宽 ——
// 这是独立于「片尾署名亮部轮换」的第二条标定判据，两条一致档位才可信。
//
// 量法（栅格 + 几何互为校验）：
//   · 栅格：把一帧按 src-over 画成覆盖率 cov，按列求墨水剖面 ink[x]=Σ_y cov。
//     一条「竖条」= ink ≥ 半高（FWHM）的连续列段（间隔 ≤ merge 的并起来）；剖面在
//     一半高度处的宽度就是条的宽度（对等宽竖条来说 FWHM = 实际宽度）。
//   · 几何：环里活着的线段按中点 x 排序，相邻 x 间隔超 --gap 就切断成组（世界单位，和分辨率无关）。
//
// 画幅口径：屏面半宽 halfW=3.3 → 画幅宽 6.6 世界单位 = 878px @PPU133。
// 用户截图里量的「40~60px / 视频区 1280px」按同一比例折算（假设屏面占满视频区宽）。
//
// 用法：
//   node .case-tmp/scope/bars.mjs [--moment=7.986,8.021,8.081,8.121] [--wins=10,24,40,60]
//   node .case-tmp/scope/bars.mjs --scan=7.90,8.30 --scanwin=24        # 逐帧数「一根/两根条」
//noinspection DuplicatedCode
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
//noinspection DuplicatedCode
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
const num = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? Number(a.slice(k.length + 3)) : d; };

const MOMENTS = str('moment', '7.986,8.021,8.081,8.121').split(',').map(Number);
const WINS = str('wins', '10,24,40,60').split(',').map(Number);
const TAU = num('tau', 0.25);          // 亮像素掩膜阈值（判定「空档里有没有墨水」）
const HALFMAX = num('halfmax', 0.5);   // 条的判定：列墨水 ≥ 峰值 × 这个比例
const MERGE = num('merge', 4);         // FWHM 列段之间 ≤ 这个像素数就并成同一条
const GAP = num('gap', 0.05);          // 几何法：相邻段 x 间隔超这个（世界单位）就断成两条
const ZEROA = num('zeroa', 1e-4);      // 几何法只认「没暗到看不见」的段（α > 这个）
const DT = 6.25, PW = 1100, PH = 640, PPU = 133;
const HALFW = 3.3;                     // 屏面半宽（世界单位），画幅宽 = 2×HALFW
const FRAME_PX = 2 * HALFW * PPU;      // 画幅宽在本工具栅格里的像素数
const VIDEO_W = num('videow', 1280);   // 用户截图里视频区的像素宽度
const OUTDIR = str('outdir', path.join(root, '.case-tmp', 'scope'));
fs.mkdirSync(OUTDIR, { recursive: true });
const SCAN = str('scan', '');
const SCANWIN = str('scanwin', '24');     // 扫描用哪几档窗口（逗号分隔）
const TAG = str('tag', '');               // 出图文件名后缀（多档并存时用，如 --tag=-w12）
const NAME = (base) => path.join(OUTDIR, `bars${TAG}-${base}.png`);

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
const BASEVARS = Object.fromEntries(Object.entries(BASE.vars || {}).map(([k, v]) => [k, (v && typeof v === 'object') ? v.b : v]));
console.log(`成品工程 ${path.basename(PDRAW)}  fx1 存着的默认档：winMs=${BASEVARS.winMs} segMs=${BASEVARS.segMs}`
  + ` ageMix=${BASEVARS.ageMix} velPow=${BASEVARS.velPow} lineW=${BASEVARS.lineW} gain=${BASEVARS.gain}`);
console.log(`音频 ${a0.name} ${(a0.durMs / 1000).toFixed(1)}s @ ${wav.rate}Hz ${wav.channels}ch`);
console.log(`画幅宽 = 2×halfW = ${(2 * HALFW).toFixed(2)} 世界单位 = ${FRAME_PX.toFixed(0)}px @PPU${PPU}`
  + `（用户口径：视频区 ${VIDEO_W}px 宽，1 世界单位 = ${(VIDEO_W / (2 * HALFW)).toFixed(1)}px）\n`);

//noinspection DuplicatedCode
function makeRig(winMs) {
  const program = parseProgram(BASE.source);
  const objState = createObjectState(BASE.seed | 0);
  const particles = [];
  const vars = { ...BASEVARS };
  if (winMs != null) vars.winMs = winMs;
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
  return { program, objState, env, particles, vars };
}

function advance(rig, target) {
  let t = rig.env.t, guard = 0;
  while (t < target) {
    t = Math.min(target, t + DT);
    rig.env.t = t;
    runProcessFrame(rig.program, rig.objState, rig.env);
    if (++guard > 60000) throw new Error('推进步数异常');
  }
}

// 一帧：src-over 覆盖率（与编辑器视口的 NormalBlending 一致）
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

// 栅格分析：列墨水剖面 → FWHM 条 + 空档里有没有墨水
function analyze(cov) {
  const ink = new Float64Array(PW);
  let litN = 0, lo = PW, hi = -1;
  for (let x = 0; x < PW; x++) {
    let s = 0;
    for (let y = 0; y < PH; y++) {
      const v = cov[y * PW + x];
      s += v;
      if (v >= TAU) { litN++; if (x < lo) lo = x; if (x > hi) hi = x; }
    }
    ink[x] = s;
  }
  if (hi < 0) return { bars: [], litN: 0, ink, span: 0, lo: 0, hi: -1, peak: 0, maxA: 0 };
  let peak = 0;
  for (let x = lo; x <= hi; x++) if (ink[x] > peak) peak = ink[x];
  const thr = peak * HALFMAX;
  const raw = [];
  let x = 0;
  while (x < PW) {
    if (ink[x] >= thr) { const b = x; while (x < PW && ink[x] >= thr) x++; raw.push([b, x - 1]); } else x++;
  }
  const merged = [];
  for (const r of raw) {
    const g = merged[merged.length - 1];
    if (g && r[0] - g[1] - 1 <= MERGE) g[1] = r[1]; else merged.push([r[0], r[1]]);
  }
  let maxA = 0;
  for (let i = 0; i < cov.length; i++) if (cov[i] > maxA) maxA = cov[i];
  const bars = merged.map(([b, e]) => {
    let mx = 0, sum = 0, y0 = PH, y1 = -1;
    for (let k = b; k <= e; k++) {
      mx = Math.max(mx, ink[k]); sum += ink[k];
      for (let y = 0; y < PH; y++) if (cov[y * PW + k] >= TAU) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    return { x0: b, x1: e, wpx: e - b + 1, center: (b + e) / 2, ink: sum, peak: mx, y0, y1, hpx: y1 - y0 + 1 };
  });
  return { bars, litN, ink, span: hi - lo + 1, lo, hi, peak, maxA };
}

// 几何分析：活着的段的 x 跨度按间隔切组（世界单位）
function geomBars(rig) {
  const vs = rig.env.view.scale, vo = rig.env.view.offset;
  const segs = [];
  for (const p of rig.particles) {
    const s = Array.isArray(p.scale) ? p.scale : [p.scale, p.scale];
    if (!s[0] || !(p.color[3] > ZEROA)) continue;
    const sx = s[0] * vs, sy = s[1] * vs;
    const hw = sx * 0.2 / 2, hh = sy * 0.2 / 2;
    const ang = p.billboard === false && p.rotation ? p.rotation[2] * Math.PI / 180 : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const cx = p.pos[0] * vs + vo[0];
    const rw = Math.abs(hw * ca) + Math.abs(hh * sa);
    segs.push({ lo: cx - rw, hi: cx + rw, c: cx, a: p.color[3] });
  }
  segs.sort((a, b) => a.c - b.c);
  const groups = [];
  for (const s of segs) {
    const g = groups[groups.length - 1];
    if (g && s.lo - g.hi <= GAP) {
      g.hi = Math.max(g.hi, s.hi); g.lo = Math.min(g.lo, s.lo); g.n++; g.ink += s.a * (s.hi - s.lo);
    } else groups.push({ lo: s.lo, hi: s.hi, n: 1, ink: s.a * (s.hi - s.lo) });
  }
  return groups.map((g) => ({ x0: g.lo, x1: g.hi, w: g.hi - g.lo, n: g.n, ink: g.ink }));
}

const toVideoPx = (w) => w / (2 * HALFW) * VIDEO_W;     // 世界宽 → 视频区像素
const fmtPct = (v) => (v * 100).toFixed(2) + '%';

// —— ① 四个对照时刻 × 四档窗口 ——
const t0 = Math.min(...MOMENTS) * 1000 - 1500;
const shots = new Map();
const rows = [];
for (const w of WINS) {
  const rig = makeRig(w);
  rig.env.t = Math.max(0, t0);
  runProcessFrame(rig.program, rig.objState, rig.env);
  const stp = rig.objState.globals.get('stp'), segs = rig.objState.globals.get('segs');
  console.log(`窗口 ${String(w).padStart(3)}ms → 环 ${segs} 槽、步长 ${stp.toFixed(7)}ms、实际窗口 ${(stp * segs).toFixed(2)}ms`);
  for (const m of MOMENTS) {
    advance(rig, m * 1000);
    const cov = render(rig);
    shots.set(`${w}@${m}`, cov);
    rows.push({ w, m, an: analyze(cov), geom: geomBars(rig) });
  }
}
console.log('');

console.log('每帧的「竖条」宽度（FWHM，列墨水≥峰值×' + HALFMAX + '，间隔≤' + MERGE + 'px 合并）');
console.log('条高 = 该条各列里亮像素（α≥' + TAU + '）的 y 跨度，画幅高 = 2×halfH = ' + (2 * 2.45 * PPU).toFixed(0) + 'px');
console.log('时刻       窗口   条数  各条宽(px)/占画幅/折合视频区px          条中心(px)     条高px(占画幅高)   墨水总跨度       几何组(世界)');
for (const m of MOMENTS) {
  for (const w of WINS) {
    const r = rows.find((x) => x.w === w && x.m === m);
    const bars = r.an.bars;
    const wpx = bars.map((b) => String(b.wpx)).join('+') || '—';
    const pct = bars.map((b) => fmtPct(b.wpx / FRAME_PX)).join('+') || '—';
    const vpx = bars.map((b) => toVideoPx(b.wpx / PPU).toFixed(0)).join('+') || '—';
    const cen = bars.map((b) => b.center.toFixed(0)).join('+') || '—';
    const hpx = bars.map((b) => `${b.hpx}(${fmtPct(b.hpx / (2 * 2.45 * PPU))})`).join('+') || '—';
    const gg = r.geom.map((g) => g.w.toFixed(3)).join('+');
    console.log(`${m.toFixed(3).padStart(7)}s  ${String(w).padStart(4)}ms  ${String(bars.length).padStart(3)}`
      + `   ${wpx.padEnd(9)} ${pct.padEnd(18)} ${vpx.padEnd(10)} ${cen.padEnd(14)} ${hpx.padEnd(18)} `
      + `${String(r.an.span).padStart(5)}px(占${fmtPct(r.an.span / FRAME_PX)})  ${gg}`);
  }
  console.log('');
}

// —— ② 默认档（winMs=24）四帧的「两根条 + 中间空」判定 ——
// 不跑 24ms 档时退到最后一档，图与表照样出。
const DW = num('dw', 0) || (WINS.includes(24) ? 24 : WINS[WINS.length - 1]);
console.log(`一帧里有几条、条间空档里还有没有墨水（winMs=${DW}，阈值 α≥${TAU}）`);
for (const m of MOMENTS) {
  const r = rows.find((x) => x.w === DW && x.m === m);
  const cov = shots.get(`${DW}@${m}`);
  const bars = r.an.bars;
  const parts = [];
  for (let i = 1; i < bars.length; i++) {
    let mx = 0, lit = 0, sum = 0;
    const y0 = [], y1 = [];
    for (let x = bars[i - 1].x1 + 1; x < bars[i].x0; x++) {
      for (let y = 0; y < PH; y++) {
        const v = cov[y * PW + x];
        if (v > mx) mx = v;
        sum += v;
        if (v >= TAU) { lit++; if (!y0.length || y < y0[0]) y0[0] = y; if (!y1.length || y > y1[0]) y1[0] = y; }
      }
    }
    parts.push(`${(bars[i].x0 - bars[i - 1].x1 - 1)}px 空档：亮像素 ${lit} 个（α峰值 ${mx.toFixed(2)}、总墨水 ${sum.toFixed(1)}`
      + (y0.length ? `、y∈[${y0[0]},${y1[0]}]` : '') + `）`);
  }
  console.log(`  t=${m.toFixed(3)}s  ${bars.length} 条：`
    + bars.map((b) => `${b.wpx}px@${b.center.toFixed(0)}（高${b.hpx}px、墨水${b.ink.toFixed(0)}）`).join(' + ')
    + (parts.length ? '\n      ' + parts.join('\n      ') : '   （单条）')
    + `\n      几何组 ${r.geom.length}：${r.geom.map((g) => g.w.toFixed(3) + '世界').join('/')}`);
}
console.log('');

// —— ③ 扫描：把一段时间里每一帧的条数统计出来（哪一帧出现两根条） ——
if (SCAN) {
  const [s0, s1] = SCAN.split(',').map(Number);
  for (const sw of String(SCANWIN).split(',').map(Number)) {
    const rig = makeRig(sw);
    rig.env.t = Math.max(0, s0 * 1000 - 1500);
    runProcessFrame(rig.program, rig.objState, rig.env);
    const census = [];
    for (let t = s0 * 1000; t <= s1 * 1000 + 1e-6; t += DT) {
      advance(rig, t);
      const an = analyze(render(rig));
      census.push({ t, n: an.bars.length, bars: an.bars, span: an.span });
    }
    const byN = new Map();
    for (const c of census) byN.set(c.n, (byN.get(c.n) || 0) + 1);
    console.log(`扫描 ${s0}~${s1}s（winMs=${sw}，每 ${DT}ms 一帧，共 ${census.length} 帧）：`
      + `条数分布 ${[...byN.entries()].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n}条×${c}`).join('、')}`);
    const multi = census.filter((x) => x.n >= 2);
    if (sw === SCANWIN.split(',').map(Number)[0]) {
      console.log('  出现 ≥2 条的帧：');
      for (const c of multi) {
        console.log(`    t=${(c.t / 1000).toFixed(3)}s  ${c.n} 条 `
          + c.bars.map((b) => `${b.wpx}px@${b.center.toFixed(0)}`).join(' + '));
      }
    } else if (multi.length) {
      const ts = multi.map((c) => (c.t / 1000).toFixed(3));
      console.log(`  ≥2 条的帧：${ts.length} 帧，落在 ${ts.join(' / ')}`);
    }
    console.log('');
  }
}

// —— 拼图 ——
//noinspection DuplicatedCode
function bg(w, h) {
  const b = new Uint8Array(w * h * 4);
  //noinspection DuplicatedCode
  for (let i = 0; i < w * h; i++) { b[i * 4] = 6; b[i * 4 + 1] = 12; b[i * 4 + 2] = 9; b[i * 4 + 3] = 255; }
  return b;
}
function colorize(cov) {
  const b = new Uint8Array(PW * PH * 4);
  for (let i = 0; i < cov.length; i++) {
    const v = Math.min(1, cov[i]);
    b[i * 4] = Math.round(30 * v); b[i * 4 + 1] = Math.round(255 * v); b[i * 4 + 2] = Math.round(110 * v); b[i * 4 + 3] = 255;
  }
  return b;
}
function cropBuf(cov, x0, cw) {
  const b = new Uint8Array(cw * PH * 4);
  for (let y = 0; y < PH; y++) for (let x = 0; x < cw; x++) {
    const s = y * PW + Math.min(PW - 1, Math.max(0, x0 + x)), d = y * cw + x;
    const v = Math.min(1, cov[s]);
    b[d * 4] = Math.round(30 * v); b[d * 4 + 1] = Math.round(255 * v); b[d * 4 + 2] = Math.round(110 * v); b[d * 4 + 3] = 255;
  }
  return b;
}
//noinspection DuplicatedCode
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

// 图 A：宽度对照（默认时刻 = 最后一个），四档窗口同一裁剪窗口并排 → 宽度可直接比
{
  const m = MOMENTS[MOMENTS.length - 1];
  const CW = num('cw', 340);
  let lo = PW, hi = -1;
  for (const w of WINS) {
    const an = rows.find((x) => x.w === w && x.m === m).an;
    if (an.hi >= 0) { lo = Math.min(lo, an.lo); hi = Math.max(hi, an.hi); }
  }
  const x0 = Math.max(0, Math.min(PW - CW, Math.round((lo + hi) / 2 - CW / 2)));
  const W = CW * WINS.length, out = bg(W, PH);
  WINS.forEach((w, i) => {
    const cb = cropBuf(shots.get(`${w}@${m}`), x0, CW);
    for (let y = 0; y < PH; y++) out.set(cb.subarray(y * CW * 4, (y + 1) * CW * 4), (y * W + i * CW) * 4);
  });
  const p = NAME('width');
  fs.writeFileSync(p, encodePNG(out, W, PH));
  console.log(`宽度对照图 → ${p} ${W}×${PH}（左→右：窗口 ${WINS.join('/')}ms，同在 t=${m.toFixed(3)}s，`
    + `裁剪 x∈[${x0}, ${x0 + CW - 1}]，画幅宽 ${FRAME_PX.toFixed(0)}px）`);
}

// 图 B：四时刻 × 默认档，整幅 2×2（缩一半）
{
  const COLS = 2, ROWS = Math.ceil(MOMENTS.length / COLS);
  const W = PW * COLS, H = PH * ROWS, out = bg(W, H);
  MOMENTS.forEach((m, i) => {
    const cb = colorize(shots.get(`${DW}@${m}`));
    const ox = (i % COLS) * PW, oy = Math.floor(i / COLS) * PH;
    for (let y = 0; y < PH; y++) out.set(cb.subarray(y * PW * 4, (y + 1) * PW * 4), ((oy + y) * W + ox) * 4);
  });
  const d = down2(out, W, H);
  const p = NAME('moments');
  fs.writeFileSync(p, encodePNG(d.buf, d.w, d.h));
  console.log(`四时刻整幅对照图 → ${p} ${d.w}×${d.h}（原 ${W}×${H} 缩一半，winMs=${DW}；`
    + `左起/上起：${MOMENTS.map((m) => m.toFixed(3) + 's').join(' / ')}）`);
}

// 图 C：四时刻 × 默认档，裁到同一竖带（全分辨率，不缩），看「一根还是两根条」
{
  const CW = 300;
  let lo = PW, hi = -1;
  for (const m of MOMENTS) {
    const an = rows.find((x) => x.w === DW && x.m === m).an;
    if (an.hi >= 0) { lo = Math.min(lo, an.lo); hi = Math.max(hi, an.hi); }
  }
  const x0 = Math.max(0, Math.min(PW - CW, Math.round((lo + hi) / 2 - CW / 2)));
  const W = CW * MOMENTS.length, out = bg(W, PH);
  MOMENTS.forEach((m, i) => {
    const cb = cropBuf(shots.get(`${DW}@${m}`), x0, CW);
    for (let y = 0; y < PH; y++) out.set(cb.subarray(y * CW * 4, (y + 1) * CW * 4), (y * W + i * CW) * 4);
  });
  const p = NAME('moments-zoom');
  fs.writeFileSync(p, encodePNG(out, W, PH));
  console.log(`四时刻竖带放大图 → ${p} ${W}×${PH}（左→右：${MOMENTS.map((m) => m.toFixed(3) + 's').join(' / ')}，`
    + `同在 winMs=${DW}，裁剪 x∈[${x0}, ${x0 + CW - 1}]；条宽 1px 就是画幅的 1/${FRAME_PX.toFixed(0)}）`);
}

process.exit(0);
