// 点云采样：把几何变成离散点。
//
// 采样方法与密度是**物体级参数**，与几何本身的精细度无关
// （低模笼子 + 独立采样密度，见 docs/editor-v18-design.md D17）。
//
// 跨端约束：本模块的随机全部走 mulberry32（与脚本运行时 rand(seed) 同一套算法），
// 保证「同种子 + 同参数 = 同结果」。生成程序要在游戏内算出同样的点，
// 所以这里任何一个 Math.random() 都会导致预览与游戏内分岔。

import { mulberry32 } from './fastmath.js';
import { triangleArea, boundsOf } from './geometry-primitives.js';
import { sampleSurfaceIndexed } from './sample-program.js';
import { edgeTable } from './mesh-assets.js';

// `edge`：沿网格的**棱**布点（正二十面体棱线那类效果）。它不是新几何，只是换个布点位置，
// 所以与 surface 共用「按长度/面积分配 + hash 抖动」的套路（§4.4）。
export const SAMPLE_METHODS = ['surface', 'edge', 'voxel', 'vertex'];

// 单物体采样上限：与播放端 maxRenderParticles 默认值对齐（设计文档 §17.3）。
export const MAX_SAMPLE_POINTS = 50000;

/**
 * 采样。
 * @param {object} geo       buildPrimitiveGeometry 的产物
 * @param {object} [opts]
 * @param {string} [opts.method='surface'] surface | voxel | vertex
 * @param {number} [opts.density=8]        每格边长的点数（surface 按面积、voxel 按体积）
 * @param {number} [opts.seed=0]           抖动/分布种子
 * @param {number} [opts.jitter=0.5]       0=规则分布，1=完全随机（仅 surface）
 * @param {boolean} [opts.shellOnly]       voxel：只保留靠近表面的点（近似体壳）
 * @param {boolean} [opts.insideTest]      由调用方提供的精确内部判定（可选）
 * @param {number} [opts.limit=MAX_SAMPLE_POINTS]
 * @returns {{positions:Float32Array, count:number, truncated:boolean, method:string, area:number}}
 */
export function sampleGeometry(geo, opts = {}) {
  const method = SAMPLE_METHODS.includes(opts.method) ? opts.method : 'surface';
  const limit = Math.max(1, opts.limit == null ? MAX_SAMPLE_POINTS : opts.limit | 0);
  const density = Math.max(0.0001, Number(opts.density) || 8);
  const seed = (Number(opts.seed) | 0) || 0;

  let out;
  if (method === 'vertex') out = sampleVertex(geo);
  else if (method === 'voxel') out = sampleVoxel(geo, density, seed, opts);
  else if (method === 'edge') out = sampleEdges(geo, density, seed, Number(opts.jitter) || 0);
  else out = sampleSurface(geo, density, seed, Number(opts.jitter) || 0);

  let truncated = false;
  let positions = out.positions;
  if (out.count > limit) {
    // 超限时按步长抽稀而不是截断：截断会让物体缺一半，抽稀至少保持形状
    const step = out.count / limit;
    const keep = new Float32Array(limit * 3);
    for (let i = 0; i < limit; i++) {
      const src = Math.min(out.count - 1, Math.floor(i * step));
      keep[i * 3] = positions[src * 3];
      keep[i * 3 + 1] = positions[src * 3 + 1];
      keep[i * 3 + 2] = positions[src * 3 + 2];
    }
    positions = keep;
    truncated = true;
  }
  return {
    positions,
    count: Math.min(out.count, limit),
    truncated,
    method,
    area: out.area || 0,
    exact: out.exact !== false,
  };
}

// —— 表面均匀采样 ——
// 按三角形面积加权分配点数（否则细分密集的区域会过密），
// 每点用面积校正的重心坐标抖动：先在三角形内均匀取点，再朝重心收缩 jitter 比例。
//
// **算法实现在 sample-program.js**（`sampleSurfaceIndexed`）：那边同时持有
// 「JS 版」与「生成程序版」，两者共用公式与常量，所以编辑器预览与游戏内必然一致。
//
// 为什么不用这里原本的 mulberry32 流：播放端脚本语言没有位运算符，算不出
// mulberry32 那类乘法+移位混合的 PRNG，只能按序号取 `hash(seed, i*8+lane)`。
// 两边要一致，编辑器侧就必须改用同一套索引化 hash（见设计文档 §19.1）。
function sampleSurface(geo, density, seed, jitter) {
  return sampleSurfaceIndexed(geo, density, seed, jitter);
}

// —— 棱采样 ——
// 按边长度加权分配点数，每条边上按 hash 取位置（与 surface 的「面积加权 + 重心抖动」同一套路，
// 只是把「面积」换成「长度」）。抖动量 `jitter` 让点沿边的切线方向散开一点：
// 0 = 严格落在棱上，1 = 完全随机（那种情况下棱线就糊了，所以面板默认给 0）。
//
// 与 surface 一样走索引化 hash：播放端脚本语言算不出 mulberry32（没有位运算符，§19.1），
// 要「预览 = 游戏内」就只能用 `hash(seed, i*8+lane)`。
function sampleEdges(geo, density, seed, jitter) {
  const T = edgeTable(geo);
  if (!T.a.length || !(T.total > 0)) return { positions: new Float32Array(0), count: 0, area: 0 };
  const d = Math.max(0.0001, Number(density) || 8);
  const count = Math.max(1, Math.min(MAX_SAMPLE_POINTS, Math.round(T.total * d)));
  const positions = new Float32Array(count * 3);
  const j = Math.min(1, Math.max(0, jitter));
  const rnd = mulberry32((seed | 0) ^ 0x9e3779b9);
  for (let i = 0; i < count; i++) {
    // 目标长度 → 落在哪条边上（二分累加长度表）
    const target = (i + 0.5) / count * T.total;
    let lo = 0, hi = T.cum.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (T.cum[mid] <= target) lo = mid; else hi = mid;
    }
    const a = T.a[lo], b = T.b[lo];
    const span = T.cum[lo + 1] - T.cum[lo];
    let t = span > 1e-9 ? (target - T.cum[lo]) / span : 0;
    if (j > 0) t = Math.min(1, Math.max(0, t + (rnd() - 0.5) * j * 0.5));
    positions[i * 3] = geo.positions[a * 3] + (geo.positions[b * 3] - geo.positions[a * 3]) * t;
    positions[i * 3 + 1] = geo.positions[a * 3 + 1] + (geo.positions[b * 3 + 1] - geo.positions[a * 3 + 1]) * t;
    positions[i * 3 + 2] = geo.positions[a * 3 + 2] + (geo.positions[b * 3 + 2] - geo.positions[a * 3 + 2]) * t;
  }
  return { positions, count, area: T.total, exact: true };
}

// 旧的 mulberry32 流式实现，保留作为**对照**（测试用它证明新旧分布等价）。
// 保留而不是删掉：换算法时最怕「悄悄换成另一种分布」，有对照才说得清差异在哪。
export function _sampleSurfaceStream(geo, density, seed, jitter) {
  const { positions, indices } = geo;
  const triCount = indices.length / 3;
  if (triCount === 0) return { positions: new Float32Array(0), count: 0, area: 0 };

  const areas = new Float64Array(triCount);
  const cum = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = triangleArea(positions, indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
    areas[t] = a;
    total += a;
    cum[t] = total;
  }
  if (total <= 0) return { positions: new Float32Array(0), count: 0, area: 0 };

  const count = Math.max(1, Math.round(total * density * density));
  const rnd = mulberry32(seed);
  const out = new Float32Array(count * 3);
  const j = Math.min(1, Math.max(0, jitter));

  for (let i = 0; i < count; i++) {
    // 按面积反查三角形（二分；三角形数通常远小于点数，线性也可接受，这里用二分）
    const target = rnd() * total;
    let lo = 0, hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < target) lo = mid + 1; else hi = mid;
    }
    const tri = lo;
    const i0 = indices[tri * 3], i1 = indices[tri * 3 + 1], i2 = indices[tri * 3 + 2];

    // 均匀重心坐标（在三角形内均匀）
    let u = rnd(), v = rnd();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    // jitter 让点在「重心」与「均匀随机」之间插值：j=0 取重心 (1/3,1/3,1/3)，
    // j=1 取均匀随机。写成 u*(1-j) + j/3 而不是 u*j + (1-j)/3——后者在 j=0 时
    // 得到 (1,0,0)，也就是取三角形第一个顶点，点会全吸到角上。
    // jitter 在「重心」与「均匀随机」之间插值：j=0 取重心 (1/3,1/3,1/3)（规则分布），
    // j=1 取均匀随机。极性容易写反——(1-j)/3 + u*j 对，u*(1-j) + j/3 会把两者调换。
    const cu = (1 - j) / 3 + u * j;
    const cv = (1 - j) / 3 + v * j;
    const cw = 1 - cu - cv;

    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] =
        positions[i0 * 3 + c] * cw +
        positions[i1 * 3 + c] * cu +
        positions[i2 * 3 + c] * cv;
    }
  }
  return { positions: out, count, area: total };
}

// —— 顶点采样 ——
function sampleVertex(geo) {
  const src = geo.positions;
  const count = src.length / 3;
  return { positions: src.slice(), count, area: 0 };
}

// —— 体素填充 ——
// 在包围盒里按 1/density 的间距布格点，用调用方给的 insideTest 判定内外。
// 没有精确判定时退化成「包围盒填充」并标记 exact=false，让面板能如实提示。
function sampleVoxel(geo, density, seed, opts) {
  const b = boundsOf(geo);
  const spacing = 1 / density;
  const rnd = mulberry32(seed);
  const out = [];
  const inside = typeof opts.insideTest === 'function' ? opts.insideTest : null;
  const shellOnly = !!opts.shellOnly;
  const n = [0, 1, 2].map(c => Math.max(1, Math.floor((b.max[c] - b.min[c]) / spacing) + 1));

  for (let iz = 0; iz < n[2]; iz++) {
    for (let iy = 0; iy < n[1]; iy++) {
      for (let ix = 0; ix < n[0]; ix++) {
        // 抖动限制在格内，避免点越出包围盒
        const jx = (rnd() - 0.5) * spacing * 0.9;
        const jy = (rnd() - 0.5) * spacing * 0.9;
        const jz = (rnd() - 0.5) * spacing * 0.9;
        const x = Math.min(b.max[0], b.min[0] + ix * spacing + jx);
        const y = Math.min(b.max[1], b.min[1] + iy * spacing + jy);
        const z = Math.min(b.max[2], b.min[2] + iz * spacing + jz);
        if (inside && !inside(x, y, z)) continue;
        if (shellOnly && inside) {
          // 六个方向只要有一个邻居在外面，就当成壳层保留
          const near = spacing * 1.01;
          const onShell =
            !inside(x + near, y, z) || !inside(x - near, y, z) ||
            !inside(x, y + near, z) || !inside(x, y - near, z) ||
            !inside(x, y, z + near) || !inside(x, y, z - near);
          if (!onShell) continue;
        }
        out.push(x, y, z);
      }
    }
  }
  return { positions: new Float32Array(out), count: out.length / 3, area: 0, exact: !!inside };
}

// —— 精确内部判定（按图元类型）——
// 只有形状能给出闭式判定的才提供；其余（网格、曲线）退化成包围盒填充。
// 返回 undefined 表示「没有精确判定」。
export function insideTestFor(primitive, params) {
  if (!params) return undefined;
  if (primitive === 'box') {
    const hx = params.width / 2, hy = params.height / 2, hz = params.depth / 2;
    return (x, y, z) => Math.abs(x) <= hx && Math.abs(y) <= hy && Math.abs(z) <= hz;
  }
  if (primitive === 'uvSphere' || primitive === 'icoSphere') {
    const r2 = params.radius * params.radius;
    return (x, y, z) => x * x + y * y + z * z <= r2;
  }
  if (primitive === 'cylinder') {
    const hz = params.height / 2;
    const r2 = params.radius * params.radius;
    return (x, y, z) => Math.abs(y) <= hz && x * x + z * z <= r2;
  }
  if (primitive === 'cone') {
    const hz = params.height / 2;
    const r = params.radius;
    return (x, y, z) => {
      if (y < -hz || y > hz) return false;
      const f = (y + hz) / params.height;   // 0 底部 → 1 尖端
      const rr = r * (1 - f);
      return x * x + z * z <= rr * rr;
    };
  }
  if (primitive === 'torus') {
    const R = params.radius, t = params.tube;
    return (x, y, z) => {
      const q = Math.hypot(x, z) - R;
      return q * q + y * y <= t * t;
    };
  }
  if (primitive === 'curve') {
    // 曲线半径 > 0 时是管状体，用「到折线的距离」判定
    const pts = params.points || [];
    if (params.radius > 0 && pts.length >= 2) {
      const r2 = params.radius * params.radius;
      return (x, y, z) => {
        for (let i = 0; i < pts.length - 1; i++) {
          const d2 = distToSegmentSq(x, y, z, pts[i], pts[i + 1]);
          if (d2 <= r2) return true;
        }
        return false;
      };
    }
  }
  return undefined;
}

function distToSegmentSq(px, py, pz, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  let t = len2 > 0 ? (apx * abx + apy * aby + apz * abz) / len2 : 0;
  t = Math.min(1, Math.max(0, t));
  const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
  return dx * dx + dy * dy + dz * dz;
}

// 采样数预估：面板实时显示「会有多少粒子」用它，不必真跑一遍采样。
export function estimateSampleCount(geo, opts = {}) {
  const method = opts.method || 'surface';
  const density = Math.max(0.0001, Number(opts.density) || 8);
  if (method === 'vertex') return geo.vertexCount;
  if (method === 'edge') {
    const T = edgeTable(geo);
    return T.total > 0 ? Math.max(1, Math.round(T.total * density)) : 0;
  }
  if (method === 'voxel') {
    const b = boundsOf(geo);
    const n = [0, 1, 2].map(c => Math.max(1, Math.floor((b.max[c] - b.min[c]) * density) + 1));
    const vol = n[0] * n[1] * n[2];
    // 壳层约为体积的 6/density 比例（对立方体近似成立），只用于提示量级
    return opts.shellOnly ? Math.max(1, Math.round(vol * Math.min(1, 6 / Math.max(1, density)))) : vol;
  }
  let area = 0;
  const { positions, indices } = geo;
  for (let t = 0; t < indices.length; t += 3) {
    area += triangleArea(positions, indices[t], indices[t + 1], indices[t + 2]);
  }
  return Math.max(1, Math.round(area * density * density));
}
