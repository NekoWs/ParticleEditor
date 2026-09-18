// 发射器 → WGSL 计算着色器（P1 预览 GPU 化的代码生成器）。
// 与 emit-compile.js 的 emitPlacement / spawnBlock 数学逐行对齐：改任一边必须同步另一边。
// 本文件只生成 setup 阶段的 WGSL 字符串与一个可测试的 JS 数值模型（GPU 无法在 Node 里跑，
// 用模型对 VM 路径的逐点比对守住语义，WGSL 字符串用结构断言守住转写）。
// process 阶段（行为/轨道/上色点）在后续轮次补。

import { coerceEmitter, emitterCount } from './emitters.js';
import { HASH_LANES, hash01, hashSalt } from './rand.js';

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
function f8(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  if (Number.isInteger(n)) return n;
  return Number(n.toPrecision(8));
}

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