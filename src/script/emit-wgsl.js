// 发射器 → WGSL 计算着色器（P1 预览 GPU 化的代码生成器）。
// 与 emit-compile.js 的 emitPlacement / spawnBlock 数学逐行对齐：改任一边必须同步另一边。
// 本文件只生成 setup 阶段的 WGSL 字符串与一个可测试的 JS 数值模型（GPU 无法在 Node 里跑，
// 用模型对 VM 路径的逐点比对守住语义，WGSL 字符串用结构断言守住转写）。
// process 阶段（行为/轨道/上色点）在后续轮次补。

import { coerceEmitter, emitterCount, coerceBehavior, AXIS_INDEX } from './emitters.js';
import { HASH_LANES, hash01, hashSalt } from './rand.js';
import { EASINGS, EASING_NONE } from '../state/constants.js';
import { cubicBezier } from './easing.js';
import { coerceCurve, isCurve } from './curves.js';
import { trackToCurve as trackToCurveRef, placementSpan, buildEmitterPseudo } from './emit-compile.js';

// —— WGSL 版 hash01：与 rand.js hash01 位级一致（WGSL u32 回绕 = JS |0 回绕）——
export const WGSL_HASH_FN = `// MurmurHash3 终结器（与 rand.js hash01 位级一致：u32 回绕 = JS |0 回绕）
fn hash01(seed: u32, salt: u32) -> f32 {
  var x: u32 = (seed ^ salt) + 0x9e3779b9u;
  x = (x ^ (x >> 16u)) * 0x85ebca6bu;
  x = (x ^ (x >> 13u)) * 0xc2b2ae35u;
  x = x ^ (x >> 16u);
  return f32(x & 0x7fffffffu) / 2147483648.0;
}
fn hashAt(seed: u32, idx: u32, lane: u32) -> f32 {
  return hash01(seed, idx * ${HASH_LANES}u + lane);
}`;

// 粒子缓冲结构（WGSL）与 JS 模型共用的字段定义：改这里两边一起变。
export const PARTICLE_FIELDS = {
  px: 0, py: 1, pz: 2,
  vx: 3, vy: 4, vz: 5,
  cr: 6, cg: 7, cb: 8, ca: 9,
  rx: 10, ry: 11, rz: 12,
  scale: 13, sx: 14, glow: 15, light: 16, life: 17, billboard: 18,
  dx: 19, dy: 20, dz: 21,
  ix: 22, sr: 23, bx: 24, by: 25, bz: 26,
};
export const PARTICLE_FIELD_COUNT = 27;

const WGSL_STRUCT = `struct Particle {
  pos: vec3<f32>, vel: vec3<f32>, color: vec4<f32>, rot: vec3<f32>,
  scale: f32, sx: f32, glow: f32, light: f32, life: f32, billboard: f32,
  dir: vec3<f32>, ix: u32, sr: f32, base: vec3<f32>,
};`;

// JS 数值模型（测试用）：粒子记录的初始形状。字段顺序与 WGSL 结构体一致。
export function newModelParticle() {
  return {
    pos: [0, 0, 0], vel: [0, 0, 0], color: [1, 1, 1, 1], rot: [0, 0, 0],
    scale: 1, sx: 1, glow: 0, light: 0, life: -1, billboard: 1,
    dir: [0, 0, 0], ix: 0, sr: 0, base: [0, 0, 0],
  };
}

// 数值转字面量：整数带 .0；非整数按 8 位有效数字（与 emit-compile 的 F() 同口径——
// 脚本侧所有浮点常量都经 toPrecision(8) 舍入，WGSL/模型必须一致，否则逐点比对会漂）。
function ff(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.0';
  if (Number.isInteger(n)) return n + '.0';
  return String(Number(n.toPrecision(8)));
}

// 模型侧的同一套舍入（WGSL 与 VM 脚本共同口径）
function f8(v) { return f8Num(v); }

// JS 模型与 WGSL 共用的排布数学（模型侧），返回 { pos, lines }？——模型直接算数，WGSL 生成用模板。
function emitDirModel(hTheta, hPhi) {
  const aa = hTheta * 6.2831853;
  const bb = hPhi * 2 - 1;
  const rr = Math.sqrt(Math.max(0, 1 - bb * bb));
  return [rr * Math.cos(aa), bb, rr * Math.sin(aa)];
}

function placementPos(em, i, n, h) {
  const f = f8;
  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    const rows = Math.max(1, Math.ceil(n / cols));
    const u = (i % cols) / Math.max(1, cols - 1);
    const v = Math.floor(i / cols) / Math.max(1, rows - 1);
    return [f(em.spanX) * (u - 0.5), 0, f(em.spanZ) * (v - 0.5)];
  }
  if (em.placement === 'line') {
    const u = i / Math.max(1, n - 1);
    return [f(em.length) * (u - 0.5), 0, 0];
  }
  if (em.placement === 'ring') {
    const u = i / n;
    return [f(em.radius) * Math.sin(6.2831853 * u), f(em.y), f(em.radius) * Math.cos(6.2831853 * u)];
  }
  if (em.placement === 'point') return [0, 0, 0];
  const h0 = h[1], h1 = h[2], h2 = h[3];
  if (em.placement === 'disc') {
    const rr = Math.sqrt(h0);
    const u = rr * f(em.radius);
    const v = 6.2831853 * h1;
    return [u * Math.cos(v), 0, u * Math.sin(v)];
  }
  if (em.placement === 'sphere') {
    if (em.place === 'spiral') {
      const turns = Math.max(1, em.turns | 0);
      const th = 3.14159265358979 * i / n;
      const zz = Math.cos(th);
      const ang = f(6.2831853 * turns) * i / n;
      const u = f(em.radius) * Math.sin(th);
      return [u * Math.cos(ang), f(em.radius) * zz, u * Math.sin(ang)];
    }
    const zz = 2 * h0 - 1;
    const rr = Math.sqrt(Math.max(0, 1 - zz * zz));
    const u = f(em.radius) * rr;
    const w = 6.2831853 * h1;
    return [u * Math.cos(w), f(em.radius) * zz, u * Math.sin(w)];
  }
  if (em.placement === 'ball') {
    const zz = 2 * h0 - 1;
    const rr = Math.sqrt(Math.max(0, 1 - zz * zz));
    const rr3 = Math.pow(h2, f8(1 / 3));
    const u = f(em.radius) * rr * rr3;
    const v = f(em.radius) * zz * rr3;
    const w = 6.2831853 * h1;
    return [u * Math.cos(w), v, u * Math.sin(w)];
  }
  if (em.placement === 'lattice') {
    const side = Math.max(2, em.n | 0);
    const d = side - 1;
    const ix = i % side, iy = Math.floor(i / side) % side, iz = Math.floor(i / (side * side));
    return [f(em.sizeX) * (ix / d - 0.5), f(em.sizeY) * (iy / d - 0.5), f(em.sizeZ) * (iz / d - 0.5)];
  }
  // cube / volume：立方体内均匀点（两排布同解）
  return [f(em.size) * (h0 - 0.5), f(em.size) * (h1 - 0.5), f(em.size) * (h2 - 0.5)];
}

/**
 * 发射器 setup 的 JS 数值模型：与 WGSL 生成器同一套数学（含 jitter/初速/寿命抖动）。
 * 返回粒子记录数组；test 用它和 VM 路径（runProgramPreview(compileEmitter(...))）逐点比对。
 */
export function emitterSetupModel(rawShape) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = newModelParticle();
    p.ix = i;
    p.sr = (i * 0.618033988749895) % 1;
    const h = {};
    for (const lane of [1, 2, 3, 4, 5, 6, 7, 8]) {
      h[lane] = hashAtModel(em.seed, i, lane);
    }
    const pos = placementPos(em, i, n, h);
    // 初始位置抖动：沿随机单位方向偏移最多 jitter 格（球面/环/球排布上就是「有厚度」）
    const jitPos = f8(em.jitter);
    if (jitPos > 0) {
      const dir = emitDirModel(h[2], h[3]);
      const rr = jitPos * h[4] * ((em.placement === 'sphere' || em.placement === 'ring' || em.placement === 'ball') ? (h[5] * 2 - 1) : 1);
      pos[0] += dir[0] * rr; pos[1] += dir[1] * rr; pos[2] += dir[2] * rr;
    }
    p.pos = pos;
    p.base = pos.slice();
    const spd = f8(em.speed);
    const jitSpd = f8(em.speedJitter);
    const dir2 = emitDirModel(h[2], h[3]);
    p.dir = dir2;
    const mag = spd > 0 ? spd * (1 + jitSpd * (h[4] - 0.5) * 2) : 0;
    p.vel = [dir2[0] * mag, dir2[1] * mag, dir2[2] * mag];
    const jitScale = f8(em.scaleJitter);
    const baseScale = f8(em.scale) * (1 + jitScale * (h[8] - 0.5) * 2);
    p.scale = baseScale;
    p.sx = baseScale;
    p.glow = em.glow ? 1 : 0;
    p.light = em.light;
    const jitLife = f8(em.lifeJitter);
    p.life = f8(em.life) >= 0 ? f8(em.life) * (1 + jitLife * (h[7] - 0.5) * 2) : -1;
    out.push(p);
  }
  return { particles: out, n };
}

// 模型侧的 hashAt：直接用 rand.js 的 hash01/hashSalt（单一来源，不重写位运算）
function hashAtModel(seed, index, lane) {
  return hash01(seed, hashSalt(index, lane));
}

// —— WGSL 代码生成 ——

const LANE = { h0: 1, h1: 2, h2: 3, theta: 2, phi: 3, jx: 4, jy: 5, jz: 6, life: 7, scale: 8 };

function placementLinesWGSL(em, n) {
  const L = [];
  const push = (s) => L.push('  ' + s);
  const h = (lane) => `hashAt(${em.seed | 0}u, idx, ${lane}u)`;
  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    const rows = Math.max(1, Math.ceil(n / cols));
    push(`let cols = ${cols}u;`);
    push(`let rows = ${rows}u;`);
    push(`let u = f32(idx % cols) / f32(max(1u, cols - 1u));`);
    push(`let v = floor(f32(idx / cols)) / f32(max(1u, rows - 1u));`);
    push(`var px = ${ff(em.spanX)} * (u - 0.5);`);
    push(`var py = 0.0;`);
    push(`var pz = ${ff(em.spanZ)} * (v - 0.5);`);
    return L;
  }
  if (em.placement === 'line') {
    const d = Math.max(1, n - 1);
    push(`let u = f32(idx) / ${ff(d)};`);
    push(`var px = ${ff(em.length)} * (u - 0.5);`);
    push(`var py = 0.0;`);
    push(`var pz = 0.0;`);
    return L;
  }
  if (em.placement === 'ring') {
    push(`let u = f32(idx) / ${ff(n)};`);
    push(`var px = ${ff(em.radius)} * sin(6.2831853 * u);`);
    push(`var py = ${ff(em.y)};`);
    push(`var pz = ${ff(em.radius)} * cos(6.2831853 * u);`);
    return L;
  }
  if (em.placement === 'point') {
    push('var px = 0.0;');
    push('var py = 0.0;');
    push('var pz = 0.0;');
    return L;
  }
  push(`let h0 = ${h(LANE.h0)};`);
  push(`let h1 = ${h(LANE.h1)};`);
  push(`let h2 = ${h(LANE.h2)};`);
  if (em.placement === 'disc') {
    push('let rr = sqrt(h0);');
    push(`let u = rr * ${ff(em.radius)};`);
    push('let v = 6.2831853 * h1;');
    push('var px = u * cos(v);');
    push('var py = 0.0;');
    push('var pz = u * sin(v);');
    return L;
  }
  if (em.placement === 'sphere') {
    if (em.place === 'spiral') {
      const turns = Math.max(1, em.turns | 0);
      push(`let th = 3.14159265358979 * f32(idx) / ${ff(n)};`);
      push('let zz = cos(th);');
      push(`let ang = ${ff(6.2831853 * turns)} * f32(idx) / ${ff(n)};`);
      push(`let u = ${ff(em.radius)} * sin(th);`);
      push('var px = u * cos(ang);');
      push(`var py = ${ff(em.radius)} * zz;`);
      push('var pz = u * sin(ang);');
      return L;
    }
    push('let zz = 2.0 * h0 - 1.0;');
    push('let rr = sqrt(max(0.0, 1.0 - zz * zz));');
    push(`let u = ${ff(em.radius)} * rr;`);
    push('let w = 6.2831853 * h1;');
    push('var px = u * cos(w);');
    push(`var py = ${ff(em.radius)} * zz;`);
    push('var pz = u * sin(w);');
    return L;
  }
  if (em.placement === 'ball') {
    push('let zz = 2.0 * h0 - 1.0;');
    push('let rr = sqrt(max(0.0, 1.0 - zz * zz));');
    push('let rr3 = pow(h2, ' + ff(1 / 3) + ');');
    push(`let u = ${ff(em.radius)} * rr * rr3;`);
    push(`let v = ${ff(em.radius)} * zz * rr3;`);
    push('let w = 6.2831853 * h1;');
    push('var px = u * cos(w);');
    push('var py = v;');
    push('var pz = u * sin(w);');
    return L;
  }
  if (em.placement === 'lattice') {
    const side = Math.max(2, em.n | 0);
    const d = side - 1;
    push(`let lx = idx % ${side}u;`);
    push(`let ly = (idx / ${side}u) % ${side}u;`);
    push(`let lz = idx / ${side * side}u;`);
    push(`var px = ${ff(em.sizeX)} * (f32(lx) / ${ff(d)} - 0.5);`);
    push(`var py = ${ff(em.sizeY)} * (f32(ly) / ${ff(d)} - 0.5);`);
    push(`var pz = ${ff(em.sizeZ)} * (f32(lz) / ${ff(d)} - 0.5);`);
    return L;
  }
  // cube / volume
  push(`var px = ${ff(em.size)} * (h0 - 0.5);`);
  push(`var py = ${ff(em.size)} * (h1 - 0.5);`);
  push(`var pz = ${ff(em.size)} * (h2 - 0.5);`);
  return L;
}

// 球面随机方向（与 emit-compile emitDir 同式）
const DIR_FN = `fn emitDir(a: f32, b: f32) -> vec3<f32> {
  let aa = a * 6.2831853;
  let bb = b * 2.0 - 1.0;
  let rr = sqrt(max(0.0, 1.0 - bb * bb));
  return vec3<f32>(rr * cos(aa), bb, rr * sin(aa));
}`;

/**
 * 发射器 setup → WGSL 计算着色器（一粒子一调用，写粒子缓冲）。
 * @param {object} rawShape 发射器原始参数（与 compileEmitter 同一形状）
 * @returns {{ok:boolean, code?:string, n?:number, reason?:string}}
 */
export function compileEmitterSetupWGSL(rawShape) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const L = [];
  L.push(WGSL_HASH_FN);
  L.push(DIR_FN);
  L.push(WGSL_STRUCT);
  L.push(`@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;`);
  L.push(`const COUNT = ${n}u;`);
  L.push('@compute @workgroup_size(64)');
  L.push('fn main(@builtin(global_invocation_id) gid: vec3<u32>) {');
  L.push('  let idx = gid.x;');
  L.push(`  if (idx >= COUNT) { return; }`);
  for (const line of placementLinesWGSL(em, n)) L.push(line);

  // 初始位置抖动
  const jitPos = Number(em.jitter) || 0;
  if (jitPos > 0) {
    const h = (lane) => `hashAt(${em.seed | 0}u, idx, ${lane}u)`;
    const signed = (em.placement === 'sphere' || em.placement === 'ring' || em.placement === 'ball');
    const rExpr = `${ff(jitPos)} * ${h(LANE.jx)}${signed ? ` * (${h(LANE.jy)} * 2.0 - 1.0)` : ''}`;
    L.push(`  let jd = emitDir(${h(LANE.theta)}, ${h(LANE.phi)});`);
    L.push(`  let jr = ${rExpr};`);
    L.push('  px += jd.x * jr;');
    L.push('  py += jd.y * jr;');
    L.push('  pz += jd.z * jr;');
  }
  // 初速与基础方向
  const spd = Number(em.speed) || 0;
  const jitSpd = Number(em.speedJitter) || 0;
  const h = (lane) => `hashAt(${em.seed | 0}u, idx, ${lane}u)`;
  L.push(`  let dir = emitDir(${h(LANE.theta)}, ${h(LANE.phi)});`);
  L.push(`  let mag = ${spd > 0 ? `${ff(spd)} * (1.0 + ${ff(jitSpd)} * (${h(LANE.jx)} - 0.5) * 2.0)` : '0.0'};`);
  L.push('  var p = Particle(');
  L.push('    vec3<f32>(px, py, pz),');
  L.push('    vec3<f32>(dir.x * mag, dir.y * mag, dir.z * mag),');
  L.push('    vec4<f32>(1.0, 1.0, 1.0, 1.0),');
  L.push('    vec3<f32>(0.0, 0.0, 0.0),');
  const jitScale = Number(em.scaleJitter) || 0;
  const baseScale = `${ff(em.scale)}${jitScale > 0 ? ` * (1.0 + ${ff(jitScale)} * (${h(LANE.scale)} - 0.5) * 2.0)` : ''}`;
  L.push(`    ${baseScale}, ${baseScale}, ${em.glow ? '1.0' : '0.0'}, ${ff(em.light)},`);
  const jitLife = Number(em.lifeJitter) || 0;
  const lifeExpr = Number(em.life) >= 0 ? `${ff(em.life)} * (1.0 + ${ff(jitLife)} * (${h(LANE.life)} - 0.5) * 2.0)` : '-1.0';
  L.push(`    ${lifeExpr}, 1.0,`);
  L.push('    dir,');
  L.push(`    idx, fract(f32(idx) * 0.618033988749895),`);
  L.push('    vec3<f32>(px, py, pz),');
  L.push('  );');
  L.push('  particles[idx] = p;');
  L.push('}');
  return { ok: true, code: L.join('\n') + '\n', n };
}

// ===================== process 阶段（WGSL + 模型） =====================
// 跨帧状态（__offset/__layerRot/环数量轨道的增量旋转）放在 FrameState 存储缓冲里，
// 由单调用的帧前导 compute 按脚本语义更新；process 只读。

const FRAME_STATE_WGSL = `struct FrameState {
  offPrevX: f32, offPrevY: f32, offPrevZ: f32,
  rotPrevX: f32, rotPrevY: f32, rotPrevZ: f32,
  ringPrevC: f32, ctfVal: f32,
  offDX: f32, offDY: f32, offDZ: f32,
  rotSinX: f32, rotCosX: f32, rotSinY: f32, rotCosY: f32, rotSinZ: f32, rotCosZ: f32,
  ocX: f32, ocY: f32, ocZ: f32,
  ringDelta: f32,
};`;

// FrameState 初始值（CPU 建缓冲时写入；-99999 是脚本侧 __offPrev/__rotPrev 的同一哨兵）
export function frameStateInitial(ringPrevC) {
  return [
    -99999, -99999, -99999,
    -99999, -99999, -99999,
    ringPrevC, 0,
    0, 0, 0,
    0, 0, 0, 0, 0, 0,
    0, 0, 0,
    0,
  ];
}

// curves.js 的 F：非整数 toFixed(4)
function f4(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.0';
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(4)));
}
function f4num(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  if (Number.isInteger(n)) return n;
  return Number(n.toFixed(4));
}

// curves.js F 同口径（4 位小数）；TSL 曲线生成器共用
export function f4Num(v) { return f4num(v); }

// 与 emit-compile F() 同口径的数值舍入（8 位有效数字）；TSL 生成器也用它做常量
export function f8Num(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  if (Number.isInteger(n)) return n;
  return Number(n.toPrecision(8));
}

// 各轴排布尺寸：直接复用 emit-compile 的 placementSpan（单一来源）

/**
 * 曲线 → WGSL 表达式（与 compileCurve 同一套语义：LUT 查表 + 嵌套 select）。
 * @returns {{modulePre:string[], expr:string}}
 */
function curveWGSL(raw, timeExpr, nameFor) {
  const c = coerceCurve(raw);
  const modulePre = [];
  if (c.type === 'const') return { modulePre, expr: f4(c.v) };
  if (c.type === 'sine') {
    const phase = Number.isFinite(c.phase) ? c.phase : 0;
    return { modulePre, expr: `${f4(c.base)} + ${f4(c.amp)} * sin(6.2831853 * (${timeExpr} / ${f4(c.periodMs)} + ${f4(phase)}))` };
  }
  const keys = c.keys;
  const tt = keys.map(k => k[0] / 1000);
  const luts = new Map();
  const lutOf = (easing) => {
    const key = Array.isArray(easing) ? easing.join(',') : String(easing);
    if (luts.has(key)) return luts.get(key);
    const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
    const vals = [];
    for (let i = 0; i <= 32; i++) vals.push(f4(cubicBezier(i / 32, p[0], p[1], p[2], p[3])));
    const name = nameFor('__lut');
    modulePre.push(`const ${name} = array<f32, 33>(${vals.join(', ')});`);
    luts.set(key, name);
    return name;
  };
  const t = `(${timeExpr} / 1000.0)`;
  let expr = f4(keys[keys.length - 1][1]);
  for (let i = keys.length - 2; i >= 0; i--) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    const easing = keys[i + 1][2];
    const span = (t1 - t0) / 1000;
    let local = span > 0 ? `((${t} - ${f4(tt[i])}) / ${f4(span)})` : '0.0';
    if (easing === EASING_NONE) {
      local = '0.0';
    } else {
      const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
      const linear = p[0] === p[1] && p[2] === p[3];
      if (!linear && !(easing === undefined || easing === 0)) {
        const lut = lutOf(easing);
        const idx = `min(31u, u32(floor(${local} * 32.0)))`;
        local = `(${lut}[${idx}] + (${lut}[${idx} + 1u] - ${lut}[${idx}]) * (${local} * 32.0 - floor(${local} * 32.0)))`;
      }
      if (c.type === 'smooth') local = `(${local} * ${local} * (3.0 - 2.0 * ${local}))`;
    }
    const seg = `${f4(v0)} + (${f4(v1)} - ${f4(v0)}) * ${local}`;
    expr = `select((${expr}), ${seg}, ${t} < ${f4(tt[i + 1])})`;
  }
  expr = `select((${expr}), ${f4(keys[0][1])}, ${t} < ${f4(tt[0])})`;
  return { modulePre, expr };
}

// 模型侧曲线求值：与 compileCurve 生成的三元/LUT 同语义（F4 舍入 + 缓动查表）
function modelCurveAt(raw, ms) {
  const c = coerceCurve(raw);
  if (c.type === 'const') return f4num(c.v);
  if (c.type === 'sine') {
    const phase = Number.isFinite(c.phase) ? c.phase : 0;
    return f4num(c.base) + f4num(c.amp) * Math.sin(6.2831853 * (ms / f4num(c.periodMs) + f4num(phase)));
  }
  const keys = c.keys;
  const t = ms / 1000;
  const tt = keys.map(k => k[0] / 1000);
  if (t < tt[0]) return f4num(keys[0][1]);
  let out = f4num(keys[keys.length - 1][1]);
  for (let i = keys.length - 2; i >= 0; i--) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    const easing = keys[i + 1][2];
    const span = (t1 - t0) / 1000;
    let local = span > 0 ? (t - tt[i]) / span : 0;
    if (easing === EASING_NONE) local = 0;
    else {
      const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
      const linear = p[0] === p[1] && p[2] === p[3];
      if (!linear && !(easing === undefined || easing === 0)) {
        const idx = Math.min(31, Math.floor(local * 32));
        const lut = [];
        for (let k = 0; k <= 32; k++) lut.push(f4num(cubicBezier(k / 32, p[0], p[1], p[2], p[3])));
        local = lut[idx] + (lut[idx + 1] - lut[idx]) * (local * 32 - Math.floor(local * 32));
      }
      if (c.type === 'smooth') local = local * local * (3 - 2 * local);
    }
    const seg = f4num(v0) + (f4num(v1) - f4num(v0)) * local;
    if (t < tt[i + 1]) out = seg;
  }
  return out;
}

// 组装伪行为：与脚本编译器共用 buildEmitterPseudo（单一来源），返回同一份行为清单。
function buildPseudoWGSL(rawShape, rawBehaviors, opts) {
  const em = coerceEmitter(rawShape);
  const kfOf = (target) => trackToCurveRef((opts.tracks || {})[target] ? opts.tracks[target].kf : null);
  const kfOfCenter = (target) => trackToCurveRef((opts.centerTracks || {})[target] ? opts.centerTracks[target].kf : null);
  return buildEmitterPseudo(em, rawShape, opts, kfOf, kfOfCenter);
}

// 组装伪行为（与 compileEmitter 同序同条件，但不含 __offset/__layerRot/__evenRing）
function buildPseudoModel(rawShape, rawBehaviors, opts) {
  return buildPseudoWGSL(rawShape, rawBehaviors, opts);
}

// 单条行为 → WGSL 循环体语句（与 emit-compile 的 emitBehavior 子集逐行对齐）
function behaviorStatementsWGSL(bhv, ctx, em) {
  const p = bhv.params || {};
  const body = [];
  const modulePre = [];
  const uniq = ctx.uniq;
  const num = (key) => {
    const raw = p[key] !== undefined ? p[key] : 0;
    if (!isCurve(raw)) return { expr: ff(Number(raw) || 0) };
    const r = curveWGSL(raw, 't', uniq);
    modulePre.push(...r.modulePre);
    const v = uniq('cv');
    body.push(`  let ${v} = ${r.expr};`);
    return { expr: v };
  };
  const spans = placementSpan(em);
  const posOf = (axis) => {
    const span = spans[axis];
    const f = axis === 'x' ? 'p.pos.x' : (axis === 'y' ? 'p.pos.y' : 'p.pos.z');
    if (!(span > 0)) return '0.0';
    return span === 1 ? f : `(${f} / ${ff(span)})`;
  };
  const ai = AXIS_INDEX[p.axis] ?? 1;
  const AX = ['x', 'y', 'z'][ai];

  if (bhv.type === 'wave') {
    const amp = num('amp'), freq = num('freq'), speed = num('speed');
    const ph = uniq('ph'), wv = uniq('wv');
    body.push(`  let ${ph} = t / 400.0 * ${speed.expr};`);
    body.push(`  let ${wv} = ${amp.expr} * sin(${posOf('x')} * ${freq.expr} + ${ph}) * cos(${posOf('z')} * ${freq.expr} - ${ph} * 0.8);`);
    const c = ['p.pos.x', 'p.pos.y', 'p.pos.z'];
    c[ai] = wv;
    body.push(`  p.pos = vec3<f32>(${c[0]}, ${c[1]}, ${c[2]});`);
    return { modulePre, body };
  }
  if (bhv.type === 'spin') {
    const speed = num('speed');
    body.push(`  p.rot.${AX} = p.rot.${AX} + ${speed.expr} * dt / 1000.0;`);
    return { modulePre, body };
  }
  if (bhv.type === 'spectrum') {
    const r = num('r'), g = num('g'), b = num('b'), speed = num('speed');
    const baseR = num('baseR'), baseG = num('baseG'), baseB = num('baseB');
    const spatial = num('spatial'), phase = num('phase');
    const ph = uniq('ph');
    body.push(`  let ${ph} = t / 400.0 * ${speed.expr} + ${phase.expr};`);
    body.push(`  p.color = vec4<f32>(clamp(${baseR.expr} + ${r.expr} * sin(${posOf('x')} * ${spatial.expr} + ${ph}), 0.0, 1.0), clamp(${baseG.expr} + ${g.expr} * cos(${posOf('z')} * ${spatial.expr} - ${ph}), 0.0, 1.0), clamp(${baseB.expr} + ${b.expr} * sin(p.pos.y), 0.0, 1.0), 1.0);`);
    return { modulePre, body };
  }
  if (bhv.type === 'gravity') {
    const g = num('g');
    const dv = `(${g.expr} * dt / 1000.0)`;
    body.push(`  p.vel = vec3<f32>(p.vel.x, p.vel.y + ${dv}, p.vel.z);`);
    body.push('  p.pos = p.pos + p.vel * (dt / 1000.0);');
    return { modulePre, body };
  }
  if (bhv.type === 'drag') {
    const factor = num('factor');
    const k = uniq('dk');
    body.push(`  let ${k} = max(0.0, 1.0 - ${factor.expr} * dt / 1000.0);`);
    body.push(`  p.vel = p.vel * ${k};`);
    return { modulePre, body };
  }
  if (bhv.type === 'spray') {
    const sp = num('speed'), spread = num('spread');
    const h = (lane) => `hashAt(${em.seed | 0}u, idx, ${lane}u)`;
    const jx = uniq('jx'), jy = uniq('jy'), jz = uniq('jz');
    body.push(`  let ${jx} = ${h(4)} * 2.0 - 1.0;`);
    body.push(`  let ${jy} = ${h(5)} * 2.0 - 1.0;`);
    body.push(`  let ${jz} = ${h(6)} * 2.0 - 1.0;`);
    const dx = uniq('dx'), dy = uniq('dy'), dz = uniq('dz'), dl = uniq('dl');
    body.push(`  let ${dx} = p.dir.x * (1.0 + ${spread.expr} * ${jx});`);
    body.push(`  let ${dy} = p.dir.y * (1.0 + ${spread.expr} * ${jy});`);
    body.push(`  let ${dz} = p.dir.z * (1.0 + ${spread.expr} * ${jz});`);
    body.push(`  let ${dl} = max(1e-6, sqrt(${dx} * ${dx} + ${dy} * ${dy} + ${dz} * ${dz}));`);
    body.push(`  p.vel = vec3<f32>(${dx} / ${dl} * ${sp.expr}, ${dy} / ${dl} * ${sp.expr}, ${dz} / ${dl} * ${sp.expr});`);
    body.push('  p.pos = p.pos + p.vel * (dt / 1000.0);');
    return { modulePre, body };
  }
  if (bhv.type === '__gate') {
    const sc = num('sc'), ct = num('ct');
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    if (em.placement === 'ring') {
      const ctf = `u32(max(1.0, floor(${ct.expr})))`;
      body.push(`  p.scale = p.sx * select(0.0, ${sc.expr}, 0.0 < ${ct.expr} && p.ix < ${ctf});`);
    } else {
      body.push(`  p.scale = p.sx * select(0.0, ${sc.expr}, p.sr * ${ff(total)} < ${ct.expr});`);
    }
    return { modulePre, body };
  }
  if (bhv.type === '__opacity') {
    const a = num('v');
    body.push(`  p.color = vec4<f32>(p.color.rgb, clamp(${a.expr}, 0.0, 1.0));`);
    return { modulePre, body };
  }
  if (bhv.type === '__color') {
    const r = num('r'), g = num('g'), b = num('b');
    body.push(`  p.color = vec4<f32>(clamp(${r.expr}, 0.0, 1.0), clamp(${g.expr}, 0.0, 1.0), clamp(${b.expr}, 0.0, 1.0), p.color.a);`);
    return { modulePre, body };
  }
  if (bhv.type === '__colorPoints') {
    const points = p.points || [];
    let tw = '';
    const sums = ['0.0', '0.0', '0.0'];
    const adds = ['0.0', '0.0', '0.0'];
    points.forEach((cp) => {
      const r = Math.max(0.001, Number(cp.radius) || 2);
      const strength = Number.isFinite(Number(cp.strength)) ? Number(cp.strength) : 1;
      const cr = cp._rgb[0], cg = cp._rgb[1], cb = cp._rgb[2];
      const dx = `(p.pos.x - ${ff(cp.pos[0])})`;
      const dy = `(p.pos.y - ${ff(cp.pos[1])})`;
      const dz = `(p.pos.z - ${ff(cp.pos[2])})`;
      const w = uniq('cw');
      const wExpr = strength !== 1 ? ` * ${ff(strength)}` : '';
      body.push(`  let ${w} = max(0.0, 1.0 - sqrt(${dx} * ${dx} + ${dy} * ${dy} + ${dz} * ${dz}) / ${ff(r)})${wExpr};`);
      if (cp.blend === 'add') {
        adds[0] = `(${adds[0]} + ${w} * ${ff(cr)})`;
        adds[1] = `(${adds[1]} + ${w} * ${ff(cg)})`;
        adds[2] = `(${adds[2]} + ${w} * ${ff(cb)})`;
      } else {
        tw = tw ? `(${tw} + ${w})` : w;
        sums[0] = `(${sums[0]} + ${w} * ${ff(cr)})`;
        sums[1] = `(${sums[1]} + ${w} * ${ff(cg)})`;
        sums[2] = `(${sums[2]} + ${w} * ${ff(cb)})`;
      }
    });
    if (points.length > 0) {
      const comps = ['r', 'g', 'b'].map((ch, i) => {
        const m = tw ? `(${sums[i]} / max(1e-6, ${tw}))` : null;
        return m ? `(${m} + ${adds[i]})` : `(p.color.${ch} + ${adds[i]})`;
      });
      body.push(`  p.color = vec4<f32>(clamp(${comps[0]}, 0.0, 1.0), clamp(${comps[1]}, 0.0, 1.0), clamp(${comps[2]}, 0.0, 1.0), p.color.a);`);
    }
    return { modulePre, body };
  }
  if (bhv.type === '__radius') {
    const v = num('v');
    const k = uniq('rk');
    body.push(`  let ${k} = (${v.expr}) / ${ff(p.r0 > 0 ? p.r0 : 1)};`);
    body.push(`  p.pos = p.base * ${k};`);
    return { modulePre, body };
  }
  if (bhv.type === '__center') {
    const x = num('x'), y = num('y'), z = num('z');
    const dx = uniq('cdx'), dy = uniq('cdy'), dz = uniq('cdz');
    body.push(`  let ${dx} = (${x.expr}) - ${ff(p.bx || 0)};`);
    body.push(`  let ${dy} = (${y.expr}) - ${ff(p.by || 0)};`);
    body.push(`  let ${dz} = (${z.expr}) - ${ff(p.bz || 0)};`);
    body.push(`  p.pos = p.pos + vec3<f32>(${dx}, ${dy}, ${dz});`);
    return { modulePre, body };
  }
  // —— 跨帧状态行为：帧前导算好的增量/旋转存 FrameState，这里只做逐粒子应用 ——
  if (bhv.type === '__offset') {
    body.push('  p.pos = p.pos + vec3<f32>(frameState.offDX, frameState.offDY, frameState.offDZ);');
    return { modulePre, body };
  }
  if (bhv.type === '__layerRot') {
    const x0 = uniq('rx0'), y0 = uniq('ry0'), z0 = uniq('rz0');
    body.push(`  let ${x0} = p.pos.x - frameState.ocX;`);
    body.push(`  let ${y0} = p.pos.y - frameState.ocY;`);
    body.push(`  let ${z0} = p.pos.z - frameState.ocZ;`);
    const y1 = uniq('ry1'), z1 = uniq('rz1');
    body.push(`  let ${y1} = ${y0} * frameState.rotCosX - ${z0} * frameState.rotSinX;`);
    body.push(`  let ${z1} = ${y0} * frameState.rotSinX + ${z0} * frameState.rotCosX;`);
    const x2 = uniq('rx2'), z2 = uniq('rz2');
    body.push(`  let ${x2} = ${x0} * frameState.rotCosY + ${z1} * frameState.rotSinY;`);
    body.push(`  let ${z2} = -${x0} * frameState.rotSinY + ${z1} * frameState.rotCosY;`);
    const x3 = uniq('rx3'), y3 = uniq('ry3');
    body.push(`  let ${x3} = ${x2} * frameState.rotCosZ - ${y1} * frameState.rotSinZ;`);
    body.push(`  let ${y3} = ${x2} * frameState.rotSinZ + ${y1} * frameState.rotCosZ;`);
    body.push(`  p.pos = vec3<f32>(${x3} + frameState.ocX, ${y3} + frameState.ocY, ${z2} + frameState.ocZ);`);
    return { modulePre, body };
  }
  if (bhv.type === '__evenRing') {
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    const ra = uniq('ra'), rcs = uniq('rcs'), rsn = uniq('rsn');
    const angExpr = p.fromBase
      ? `6.2831853 * f32(p.ix) * (1.0 / frameState.ctfVal - 1.0 / ${ff(total)})`
      : '6.2831853 * f32(p.ix) * frameState.ringDelta';
    body.push(`  let ${ra} = ${angExpr};`);
    body.push(`  let ${rcs} = cos(${ra});`);
    body.push(`  let ${rsn} = sin(${ra});`);
    body.push(`  p.pos = vec3<f32>(p.pos.x * ${rcs} + p.pos.z * ${rsn}, p.pos.y, -p.pos.x * ${rsn} + p.pos.z * ${rcs});`);
    return { modulePre, body };
  }
  return { modulePre, body };
}

/**
 * 发射器 process → WGSL 计算着色器模块（含帧前导 compute 与逐粒子 process 两个入口）。
 * 跨帧状态（__offset/__layerRot/环数量轨道增量旋转）存 FrameState，由单调用帧前导更新。
 * @returns {{ok:boolean, code?:string, n?:number, needsPrelude?:boolean, reason?:string}}
 */
export function compileEmitterProcessWGSL(rawShape, rawBehaviors = [], opts = {}) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const behaviors = (rawBehaviors || []).filter(b => b && b.on !== false).map(coerceBehavior).filter(Boolean);
  const { prePseudo, pseudo } = buildPseudoWGSL(rawShape, rawBehaviors, opts);
  const all = [...prePseudo, ...behaviors, ...pseudo];
  let seq = 0;
  const uniq = (base) => `__w${seq++}_${base}`;
  const modulePre = [];
  const body = [];
  const preludeLets = [];
  const preludeStmts = [];
  // 帧前导：把时间相关曲线求值放这里（单调用），增量/旋转更新 FrameState
  const curveLet = (raw, base) => {
    if (!isCurve(raw)) return ff(Number(raw) || 0);
    const r = curveWGSL(raw, 't', uniq);
    modulePre.push(...r.modulePre);
    const v = uniq(base);
    preludeLets.push(`  let ${v} = ${r.expr};`);
    return v;
  };
  let needsPrelude = false;
  for (const b of all) {
    const p = b.params || {};
    if (b.type === '__offset') {
      needsPrelude = true;
      const x = curveLet(p.x, 'cv'), y = curveLet(p.y, 'cv'), z = curveLet(p.z, 'cv');
      preludeStmts.push(`  s.offDX = select((${x}) - s.offPrevX, ${x}, s.offPrevX < -9000.0);`);
      preludeStmts.push(`  s.offDY = select((${y}) - s.offPrevY, ${y}, s.offPrevY < -9000.0);`);
      preludeStmts.push(`  s.offDZ = select((${z}) - s.offPrevZ, ${z}, s.offPrevZ < -9000.0);`);
      preludeStmts.push(`  s.offPrevX = ${x};`);
      preludeStmts.push(`  s.offPrevY = ${y};`);
      preludeStmts.push(`  s.offPrevZ = ${z};`);
    } else if (b.type === '__layerRot') {
      needsPrelude = true;
      const deg = ['x', 'y', 'z'].map((a) => curveLet(p[a] != null ? p[a] : 0, 'cv'));
      const oc = { x: curveLet(p.ox != null ? p.ox : 0, 'oc'), y: curveLet(p.oy != null ? p.oy : 0, 'oc'), z: curveLet(p.oz != null ? p.oz : 0, 'oc') };
      for (const [i, a] of ['x', 'y', 'z'].entries()) {
        const rn = uniq('rr' + a), dn = uniq('dr' + a);
        preludeLets.push(`  let ${rn} = (${deg[i]}) * 0.0174532925199433;`);
        preludeLets.push(`  let ${dn} = select(${rn} - s.rotPrev${a.toUpperCase()}, ${rn}, s.rotPrev${a.toUpperCase()} < -9000.0);`);
        preludeStmts.push(`  s.rotPrev${a.toUpperCase()} = ${rn};`);
        preludeStmts.push(`  s.rotSin${a.toUpperCase()} = sin(${dn});`);
        preludeStmts.push(`  s.rotCos${a.toUpperCase()} = cos(${dn});`);
      }
      preludeStmts.push(`  s.ocX = ${oc.x};`);
      preludeStmts.push(`  s.ocY = ${oc.y};`);
      preludeStmts.push(`  s.ocZ = ${oc.z};`);
    } else if (b.type === '__evenRing') {
      needsPrelude = true;
      const ct = curveLet(p.ct, 'cv');
      preludeStmts.push(`  s.ctfVal = max(1.0, floor(${ct}));`);
      if (!p.fromBase) {
        preludeStmts.push('  s.ringDelta = 1.0 / s.ctfVal - 1.0 / s.ringPrevC;');
        preludeStmts.push('  s.ringPrevC = s.ctfVal;');
      }
    } else {
      const st = behaviorStatementsWGSL(b, { uniq }, em);
      modulePre.push(...st.modulePre);
      body.push(...st.body);
    }
  }
  const L = [];
  L.push(WGSL_HASH_FN);
  for (const s of modulePre) L.push(s);
  L.push(WGSL_STRUCT);
  L.push('@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;');
  L.push('struct Uniforms { time: f32, dt: f32 };');
  L.push('@group(0) @binding(1) var<uniform> frame: Uniforms;');
  if (needsPrelude) L.push(FRAME_STATE_WGSL);
  if (needsPrelude) L.push('@group(0) @binding(2) var<storage, read_write> frameState: FrameState;');
  L.push(`const COUNT = ${n}u;`);
  if (needsPrelude) {
    L.push('@compute @workgroup_size(1)');
    L.push('fn frameAdvance(@builtin(global_invocation_id) gid: vec3<u32>) {');
    L.push('  if (gid.x != 0u) { return; }');
    L.push('  let t = frame.time;');
    L.push('  var s = frameState;');
    for (const s of preludeLets) L.push(s);
    for (const s of preludeStmts) L.push(s);
    L.push('  frameState = s;');
    L.push('}');
  }
  L.push('@compute @workgroup_size(64)');
  L.push('fn process(@builtin(global_invocation_id) gid: vec3<u32>) {');
  L.push('  let idx = gid.x;');
  L.push('  if (idx >= COUNT) { return; }');
  L.push('  let t = frame.time;');
  L.push('  let dt = frame.dt;');
  L.push('  var p = particles[idx];');
  for (const s of body) L.push('  ' + s);
  L.push('  particles[idx] = p;');
  L.push('}');
  return { ok: true, code: L.join('\n') + '\n', n, needsPrelude };
}

// —— process 的 JS 数值模型（与 VM 路径逐点比对用；WGSL 语句与模型同一套数学）——

function modelBehaviorStep(particles, all, em, spans, t, dt, st) {
  const pn = (key, params) => {
    const raw = params[key] !== undefined ? params[key] : 0;
    return isCurve(raw) ? modelCurveAt(raw, t) : f8(Number(raw) || 0);
  };
  const integrate = (w) => {
    w.pos[0] += w.vel[0] * dt / 1000;
    w.pos[1] += w.vel[1] * dt / 1000;
    w.pos[2] += w.vel[2] * dt / 1000;
  };
  // —— 帧级 pre（与帧前导 compute 同语义：按脚本行为顺序先算增量/旋转）——
  const pre = {};
  for (const bhv of all) {
    const p = bhv.params || {};
    if (bhv.type === '__offset') {
      const x = pn('x', p), y = pn('y', p), z = pn('z', p);
      pre.offD = [
        st.offPrev[0] < -9000 ? x : x - st.offPrev[0],
        st.offPrev[1] < -9000 ? y : y - st.offPrev[1],
        st.offPrev[2] < -9000 ? z : z - st.offPrev[2],
      ];
      st.offPrev = [x, y, z];
    } else if (bhv.type === '__layerRot') {
      const deg = ['x', 'y', 'z'].map((a) => pn(a, p));
      pre.rotS = [0, 0, 0];
      pre.rotC = [0, 0, 0];
      for (const [i] of ['x', 'y', 'z'].entries()) {
        const rn = deg[i] * 0.0174532925199433;
        const dn = st.rotPrev[i] < -9000 ? rn : rn - st.rotPrev[i];
        st.rotPrev[i] = rn;
        pre.rotS[i] = Math.sin(dn);
        pre.rotC[i] = Math.cos(dn);
      }
      pre.oc = [pn('ox', p), pn('oy', p), pn('oz', p)];
    } else if (bhv.type === '__evenRing') {
      const ct = pn('ct', p);
      pre.ctf = Math.max(1, Math.floor(ct));
      if (!p.fromBase) {
        pre.ringDelta = 1 / pre.ctf - 1 / st.ringPrevC;
        st.ringPrevC = pre.ctf;
      }
    }
  }
  // —— 逐粒子 body ——
  for (const bhv of all) {
    const p = bhv.params || {};
    for (const w of particles) {
      const posOf = (axis) => {
        const span = spans[axis];
        const f = w.pos[{ x: 0, y: 1, z: 2 }[axis]];
        if (!(span > 0)) return 0;
        return span === 1 ? f : f / span;
      };
      if (bhv.type === 'wave') {
        const amp = pn('amp', p), freq = pn('freq', p), speed = pn('speed', p);
        const ph = t / 400 * speed;
        const wv = amp * Math.sin(posOf('x') * freq + ph) * Math.cos(posOf('z') * freq - ph * 0.8);
        const ai = AXIS_INDEX[p.axis] ?? 1;
        w.pos[ai] = wv;
      } else if (bhv.type === 'spin') {
        const ai = AXIS_INDEX[p.axis] ?? 1;
        w.rot[ai] += pn('speed', p) * dt / 1000;
      } else if (bhv.type === 'spectrum') {
        const r = pn('r', p), g = pn('g', p), b = pn('b', p), speed = pn('speed', p);
        const baseR = pn('baseR', p), baseG = pn('baseG', p), baseB = pn('baseB', p);
        const spatial = pn('spatial', p), phase = pn('phase', p);
        const ph = t / 400 * speed + phase;
        w.color = [
          Math.min(1, Math.max(0, baseR + r * Math.sin(posOf('x') * spatial + ph))),
          Math.min(1, Math.max(0, baseG + g * Math.cos(posOf('z') * spatial - ph))),
          Math.min(1, Math.max(0, baseB + b * Math.sin(w.pos[1]))),
          1,
        ];
      } else if (bhv.type === 'gravity') {
        const g = pn('g', p);
        w.vel[1] += g * dt / 1000;
        integrate(w);
      } else if (bhv.type === 'drag') {
        const k = Math.max(0, 1 - pn('factor', p) * dt / 1000);
        w.vel[0] *= k; w.vel[1] *= k; w.vel[2] *= k;
      } else if (bhv.type === 'spray') {
        const sp = pn('speed', p), spread = pn('spread', p);
        const jx = hashAtModel(em.seed, w.ix, 4) * 2 - 1;
        const jy = hashAtModel(em.seed, w.ix, 5) * 2 - 1;
        const jz = hashAtModel(em.seed, w.ix, 6) * 2 - 1;
        const dx = w.dir[0] * (1 + spread * jx);
        const dy = w.dir[1] * (1 + spread * jy);
        const dz = w.dir[2] * (1 + spread * jz);
        const dl = Math.max(1e-6, Math.sqrt(dx * dx + dy * dy + dz * dz));
        w.vel = [dx / dl * sp, dy / dl * sp, dz / dl * sp];
        integrate(w);
      } else if (bhv.type === '__gate') {
        const sc = pn('sc', p), ct = pn('ct', p);
        const total = Math.max(1, Math.round(Number(p.n) || 0));
        const visible = em.placement === 'ring'
          ? (0 < ct && w.ix < Math.floor(Math.max(1, ct)))
          : (w.sr * total < ct);
        w.scale = w.sx * (visible ? sc : 0);
      } else if (bhv.type === '__opacity') {
        w.color[3] = Math.min(1, Math.max(0, pn('v', p)));
      } else if (bhv.type === '__color') {
        w.color[0] = Math.min(1, Math.max(0, pn('r', p)));
        w.color[1] = Math.min(1, Math.max(0, pn('g', p)));
        w.color[2] = Math.min(1, Math.max(0, pn('b', p)));
      } else if (bhv.type === '__colorPoints') {
        const points = p.points || [];
        let hasMix = false;
        let tw = 0;
        const sums = [0, 0, 0], adds = [0, 0, 0];
        for (const cp of points) {
          const r = Math.max(0.001, Number(cp.radius) || 2);
          const strength = Number.isFinite(Number(cp.strength)) ? Number(cp.strength) : 1;
          const dx = w.pos[0] - f8(cp.pos[0]);
          const dy = w.pos[1] - f8(cp.pos[1]);
          const dz = w.pos[2] - f8(cp.pos[2]);
          const cw = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy + dz * dz) / r) * strength;
          if (cp.blend === 'add') {
            adds[0] += cw * f8(cp._rgb[0]); adds[1] += cw * f8(cp._rgb[1]); adds[2] += cw * f8(cp._rgb[2]);
          } else {
            hasMix = true;
            tw += cw;
            sums[0] += cw * f8(cp._rgb[0]); sums[1] += cw * f8(cp._rgb[1]); sums[2] += cw * f8(cp._rgb[2]);
          }
        }
        if (points.length > 0) {
          // 与生成脚本同语义：只要存在 mix 点就走 0/max(1e-6,tw) 公式（权重全 0 时结果 0，脚本原样如此）
          w.color[0] = Math.min(1, Math.max(0, (hasMix ? sums[0] / Math.max(1e-6, tw) : w.color[0]) + adds[0]));
          w.color[1] = Math.min(1, Math.max(0, (hasMix ? sums[1] / Math.max(1e-6, tw) : w.color[1]) + adds[1]));
          w.color[2] = Math.min(1, Math.max(0, (hasMix ? sums[2] / Math.max(1e-6, tw) : w.color[2]) + adds[2]));
        }
      } else if (bhv.type === '__radius') {
        const k = pn('v', p) / f8(p.r0 > 0 ? p.r0 : 1);
        w.pos = [w.base[0] * k, w.base[1] * k, w.base[2] * k];
      } else if (bhv.type === '__center') {
        w.pos[0] += pn('x', p) - f8(p.bx || 0);
        w.pos[1] += pn('y', p) - f8(p.by || 0);
        w.pos[2] += pn('z', p) - f8(p.bz || 0);
      } else if (bhv.type === '__offset') {
        w.pos[0] += pre.offD[0];
        w.pos[1] += pre.offD[1];
        w.pos[2] += pre.offD[2];
      } else if (bhv.type === '__layerRot') {
        const x0 = w.pos[0] - pre.oc[0], y0 = w.pos[1] - pre.oc[1], z0 = w.pos[2] - pre.oc[2];
        const y1 = y0 * pre.rotC[0] - z0 * pre.rotS[0];
        const z1 = y0 * pre.rotS[0] + z0 * pre.rotC[0];
        const x2 = x0 * pre.rotC[1] + z1 * pre.rotS[1];
        const z2 = -x0 * pre.rotS[1] + z1 * pre.rotC[1];
        const x3 = x2 * pre.rotC[2] - y1 * pre.rotS[2];
        const y3 = x2 * pre.rotS[2] + y1 * pre.rotC[2];
        w.pos = [x3 + pre.oc[0], y3 + pre.oc[1], z2 + pre.oc[2]];
      } else if (bhv.type === '__evenRing') {
        const total = Math.max(1, Math.round(Number(p.n) || 0));
        const ra = p.fromBase
          ? 6.2831853 * w.ix * (1 / pre.ctf - 1 / total)
          : 6.2831853 * w.ix * pre.ringDelta;
        const cs = Math.cos(ra), sn = Math.sin(ra);
        w.pos = [w.pos[0] * cs + w.pos[2] * sn, w.pos[1], -w.pos[0] * sn + w.pos[2] * cs];
      }
    }
  }
}

/**
 * process 的 JS 数值模型：spawn（emitterSetupModel）后按 times 逐帧跑全部行为（含跨帧状态）。
 * times 必须递增；第一帧 dt 按 VM 语义（__fxLastT=-50）取 50。
 * @returns {{particles:object[]}}
 */
export function emitterProcessModel(rawShape, rawBehaviors = [], opts = {}, times = [0]) {
  const em = coerceEmitter(rawShape);
  const spawn = emitterSetupModel(rawShape);
  const particles = spawn.particles;
  const behaviors = (rawBehaviors || []).filter(b => b && b.on !== false).map(coerceBehavior).filter(Boolean);
  const { prePseudo, pseudo } = buildPseudoModel(rawShape, rawBehaviors, opts);
  const all = [...prePseudo, ...behaviors, ...pseudo];
  const spans = placementSpan(em);
  // 帧状态：与脚本顶层变量同语义（哨兵 -99999；环初始计数 = 铺满总数）
  const evenRing = all.find(b => b.type === '__evenRing');
  const st = {
    offPrev: [-99999, -99999, -99999],
    rotPrev: [-99999, -99999, -99999],
    ringPrevC: evenRing ? Math.max(1, Math.round(Number(evenRing.params.n) || 0)) : 0,
  };
  let lastT = -50;
  for (const T of times) {
    const dt = T - lastT;
    lastT = T;
    modelBehaviorStep(particles, all, em, spans, T, dt, st);
  }
  return { particles };
}