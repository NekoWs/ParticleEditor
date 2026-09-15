// 表面采样：**算法与它的生成程序写在同一个文件里**。
//
// 为什么必须放一起：这是 §19 的核心——采样要能在游戏内现算，而不是把坐标烘进文件。
// 于是同一套算法有两个执行环境：
//   (a) 编辑器侧：`sampleSurfaceIndexed()` 直接求值（JS）；
//   (b) 播放端：`surfaceSamplerSource()` 生成的 pdraw 脚本，由播放端解释器跑。
// 两者必须**逐点一致**。把它们写在一个文件、共用同一份公式与同一套常量，
// 让「不会漂」成为结构上的事实，而不是靠人记得两边一起改。
//
// 随机为什么用索引化 hash 而不是 mulberry32：
// 播放端脚本语言**没有位运算符**（无 `<<`/`>>>`、无 `imul`），算不出 mulberry32 那类
// 乘法+移位混合的 PRNG。它能用的只有 `hash(seed, salt)`（MurmurHash3 终结器）。
// 所以采样也必须改成「第 i 个点取 hash(seed, i*8+lane)」这种**按序号索引**的形式——
// 不再是共享的随机流（流依赖调用次序，程序里没法复现）。

import { hash01, hashSalt, HASH_LANES } from './rand.js';

// 用途 lane（沿用 emit-compile 的约定：salt = i*8 + lane）
export const SAMPLE_LANES = {
  tri: 1,      // 选哪个三角形
  u: 2,        // 重心坐标 u
  v: 3,        // 重心坐标 v
};

// 顶点坐标在程序里以 1/64 格为单位的整数存储（与 compile.js 的 QUANT 同口径）。
// 除以 64 是 2 的幂，精确无误差。
export const VERT_QUANT = 64;

/** 三角形面积（与 geometry-primitives 的 triangleArea 同一公式：叉积模长的一半） */
function triArea(positions, i0, i1, i2) {
  const ax = positions[i1 * 3] - positions[i0 * 3];
  const ay = positions[i1 * 3 + 1] - positions[i0 * 3 + 1];
  const az = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
  const bx = positions[i2 * 3] - positions[i0 * 3];
  const by = positions[i2 * 3 + 1] - positions[i0 * 3 + 1];
  const bz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
}

/**
 * 按面积累计表反查三角形。
 *
 * 编辑器侧用二分、生成程序里用线性扫描。**两者必须取到同一个下标**——
 * 因为 `cum` 单调不减，`第一个 ≥ target 的下标` 是唯一确定的，两种找法结果相同。
 * 这里是二分版（点数多时省时间）。
 */
function pickTriangle(cum, target) {
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < target) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * 采样所需的三张表。前两张要写进生成程序，第三张（顶点表）也是——
 * 它们的大小只与几何有关，**与点数无关**，这正是程序化比烘焙省体积的原因。
 *
 * @param {object} geo buildPrimitiveGeometry 的产物
 * @param {number} density 每单位面积的密度（点数 ≈ 总面积 × density²）
 * @returns {{count:number, tri:number[], cum:number[], total:number, verts:Float32Array}}
 */
export function surfaceSampleTables(geo, density) {
  const positions = geo.positions;
  const indices = geo.indices;
  const triCount = indices.length / 3;
  const cum = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    total += triArea(positions, indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
    cum[t] = total;
  }
  const count = total > 0 ? Math.max(1, Math.round(total * density * density)) : 0;
  return {
    count,
    tri: Array.from(indices),
    cum: Array.from(cum),
    total,
    verts: positions,
  };
}

/**
 * 从三张表算出点（编辑器侧）。
 * 公式与 `surfaceSamplerSource()` 生成的程序**完全相同**（同一个文件、同一批常量）。
 */
export function sampleFromTables(T, seed, jitter) {
  const { tri, cum, total, count, verts } = T;
  const j = Math.min(1, Math.max(0, Number(jitter) || 0));
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const target = hash01(seed, hashSalt(i, SAMPLE_LANES.tri)) * total;
    const t = pickTriangle(cum, target);
    // 均匀重心坐标：u+v>1 时折回三角形内
    let u = hash01(seed, hashSalt(i, SAMPLE_LANES.u));
    let v = hash01(seed, hashSalt(i, SAMPLE_LANES.v));
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const cu = (1 - j) / 3 + u * j;
    const cv = (1 - j) / 3 + v * j;
    const cw = 1 - cu - cv;
    const i0 = tri[t * 3], i1 = tri[t * 3 + 1], i2 = tri[t * 3 + 2];
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] =
        verts[i0 * 3 + c] * cw +
        verts[i1 * 3 + c] * cu +
        verts[i2 * 3 + c] * cv;
    }
  }
  return { positions: out, count, method: 'surface', area: total, exact: true };
}

/** 索引化 hash 表面采样（编辑器侧入口） */
export function sampleSurfaceIndexed(geo, density, seed, jitter) {
  return sampleFromTables(surfaceSampleTables(geo, density), seed, jitter);
}

// —— 生成程序 ——

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  // 8 位有效数字：采样的中间量（面积、重心）对精度敏感，4 位会累积出可见偏差
  return String(Number(v.toPrecision(8)));
};

function intArray(name, values, perLine = 24) {
  const parts = [];
  for (let i = 0; i < values.length; i += perLine) {
    parts.push('  ' + Array.prototype.slice.call(values, i, i + perLine).join(','));
  }
  return `const ${name} = [\n${parts.join(',\n')}\n]`;
}

/**
 * 生成「在游戏内现算这些点」的 pdraw 脚本。
 *
 * 只用播放端已有内建：`hash` / 四则与比较 / 数组下标。
 * **没有逐点坐标数组**——只有顶点表与三角形表（3·三角形数个整数）和面积累计表，
 * 三者的大小**与点数无关**。这就是 §19 要的参数化生成。
 *
 * 生成的结构：
 * ```
 * const st_p   = [ ...顶点坐标 ×64... ]
 * const st_tri = [ ...三角形顶点下标... ]
 * const st_cum = [ ...面积累计... ]
 * func setup() {
 *   let i = 0
 *   while (i < count) {
 *     <按 hash 选三角形、算重心坐标、插值出位置>
 *     this.spawn({...})
 *     p.position = [st_x / 64, st_y / 64, st_z / 64]
 *     i = i + 1
 *   }
 * }
 * ```
 *
 * @param {object} T surfaceSampleTables 的结果
 * @param {object} [opts] { seed, jitter }
 * @returns {{consts:string[], body:string[], count:number}} body 是循环体内的语句（不含 spawn）
 */
export function surfaceSamplerSource(T, opts = {}) {
  const seed = (opts.seed | 0) || 0;
  const jitter = Math.min(1, Math.max(0, Number(opts.jitter) || 0));
  const L = SAMPLE_LANES;
  const last = Math.max(0, T.cum.length - 1);
  const q = VERT_QUANT;

  const consts = [
    intArray('st_p', Array.from(T.verts, v => Math.round(v * q))),
    intArray('st_tri', T.tri),
    intArray('st_cum', T.cum.map(v => Number(v.toPrecision(8)))),
  ];

  const body = [];
  // 选三角形：先按 hash 取目标面积，再在累计表里找第一个 ≥ 它的下标。
  // 线性扫描与编辑器侧的二分等价（cum 单调不减，答案唯一），且不需要位运算。
  body.push(`let st_target = hash(${seed}, i * ${HASH_LANES} + ${L.tri}) * ${F(T.total)}`);
  body.push('let st_t = 0');
  body.push(`while (st_t < ${last} && st_cum[st_t] < st_target) { st_t = st_t + 1 }`);
  body.push(`let st_u = hash(${seed}, i * ${HASH_LANES} + ${L.u})`);
  body.push(`let st_v = hash(${seed}, i * ${HASH_LANES} + ${L.v})`);
  body.push('if (st_u + st_v > 1) { st_u = 1 - st_u; st_v = 1 - st_v }');
  // jitter 在「重心」与「均匀随机」之间插值：j=0 取重心（规则分布），j=1 取均匀随机
  body.push(`let st_cu = ${F((1 - jitter) / 3)} + st_u * ${F(jitter)}`);
  body.push(`let st_cv = ${F((1 - jitter) / 3)} + st_v * ${F(jitter)}`);
  body.push('let st_cw = 1 - st_cu - st_cv');
  body.push('let st_i0 = st_tri[st_t * 3]');
  body.push('let st_i1 = st_tri[st_t * 3 + 1]');
  body.push('let st_i2 = st_tri[st_t * 3 + 2]');
  // 三个轴各算一次插值（脚本语言不能对取回来的 vec 取索引，所以逐分量写）
  body.push(`let st_x = (st_p[st_i0 * 3] * st_cw + st_p[st_i1 * 3] * st_cu + st_p[st_i2 * 3] * st_cv) / ${q}`);
  body.push(`let st_y = (st_p[st_i0 * 3 + 1] * st_cw + st_p[st_i1 * 3 + 1] * st_cu + st_p[st_i2 * 3 + 1] * st_cv) / ${q}`);
  body.push(`let st_z = (st_p[st_i0 * 3 + 2] * st_cw + st_p[st_i1 * 3 + 2] * st_cu + st_p[st_i2 * 3 + 2] * st_cv) / ${q}`);

  return { consts, body, count: T.count };
}
