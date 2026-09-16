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

import { hash01, hashSalt, HASH_LANES } from '../geom/rand.js';
import { edgeTable } from '../mesh-assets.js';
import { boundsOf } from '../geom/geometry-primitives.js';

// 用途 lane（沿用 emit-compile 的约定：salt = i*8 + lane）
export const SAMPLE_LANES = {
  tri: 1,      // 选哪个三角形
  u: 2,        // 重心坐标 u
  v: 3,        // 重心坐标 v
  edge: 4,     // 棱采样：每点的轻微抖动（棱本身由「序号 → 长度」均匀定位，不需要随机选）
  vx: 5,       // 体素：格点抖动的三个分量
  vy: 6,
  vz: 7,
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
  const areas = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = triArea(positions, indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
    areas[t] = a;
    total += a;
    cum[t] = total;
  }
  const count = total > 0 ? Math.max(1, Math.round(total * density * density)) : 0;

  // 每个三角形分几个点：按面积**确定性**分配（最大余数法，和恰好等于 count）。
  // 确定性是规则点阵的前提——「第 i 个点落在哪个三角形、是它内部第几个」要能直接算出来；
  // 旧做法（hash 随机挑三角形）做不到，于是「规则分布」只剩「点堆在重心」这一种可能
  // （那正是「立方体不像立方体」的根因）。
  const nt = new Array(triCount).fill(0);
  if (triCount > 0 && count > 0) {
    // 注意 `areas` 是 Float64Array：它的 `.map` 返回**数值数组**，回调里返回对象会被强制
    // 转成 NaN（早先就是这么丢掉了 39 个点：`order[k].idx` 全是 undefined，补点加到了
    // 数组的 "undefined" 属性上）。所以这里用 `Array.from` 显式转成普通数组。
    const raw = Array.from(areas, a => (total > 0 ? (a / total) * count : 0));
    let assigned = 0;
    for (let t = 0; t < triCount; t++) { nt[t] = Math.floor(raw[t]); assigned += nt[t]; }
    let left = count - assigned;
    // 余数最大者优先补；相等时按序号（两端必须同序，否则预览与游戏内会差一个点）
    const order = raw
      .map((r, idx) => ({ idx, frac: r - Math.floor(r) }))
      .sort((a, b) => (b.frac - a.frac) || (a.idx - b.idx));
    for (let k = 0; left > 0 && k < order.length; k++, left--) nt[order[k].idx]++;
    if (left > 0) nt[0] += left;   // 面积全 0 之类的退化情况：别把总数弄丢
  }
  // 每三角形的格点规模 + 起始序号（生成程序按 cumN 线性扫描反查）
  const cols = new Array(triCount).fill(1);
  const rows = new Array(triCount).fill(1);
  const cumN = new Array(triCount + 1).fill(0);
  for (let t = 0; t < triCount; t++) {
    const m = nt[t];
    const c = m <= 1 ? 1 : Math.max(1, Math.round(Math.sqrt(m)));   // 格点尽量接近方形
    cols[t] = c;
    rows[t] = m <= 0 ? 1 : Math.ceil(m / c);
    cumN[t + 1] = cumN[t] + m;
  }
  return {
    count,
    tri: Array.from(indices),
    cum: Array.from(cum),
    total,
    verts: positions,
    nt,
    cols,
    rows,
    cumN,
  };
}

/**
 * 从三张表算出点（编辑器侧）。
 * 公式与 `surfaceSamplerSource()` 生成的程序**完全相同**（同一个文件、同一批常量）。
 */
export function sampleFromTables(T, seed, jitter) {
  const { tri, count, verts, cols, rows, cumN } = T;
  const j = Math.min(1, Math.max(0, Number(jitter) || 0));
  const out = new Float32Array(count * 3);
  const triCount = cols.length;
  for (let i = 0; i < count; i++) {
    // 反查「第 i 个点属于哪个三角形」：cumN 是每三角形**起始序号**的前缀表，
    // 与生成程序里的线性扫描同义（单调不减 → 答案唯一）。
    let t = 0;
    while (t < triCount - 1 && cumN[t + 1] <= i) t++;
    const k = i - cumN[t];
    // 三角形内的**格点**位置（规则排布的来源）：cols×rows 均匀铺，越界镜像折回
    let u = cols[t] > 0 ? ((k % cols[t]) + 0.5) / cols[t] : 0.5;
    let v = rows[t] > 0 ? (Math.floor(k / cols[t]) + 0.5) / rows[t] : 0.5;
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    if (j > 0) {
      // jitter 在「格点」与「均匀随机」之间插值：**两个端点都铺满**整个三角形。
      // 旧实现按 `(1-j)/3 + u·j` 混合重心坐标，j<1 时只覆盖中间一块
      // （j=0.5 → 1/4 面积），那才是「立方体不像立方体」的根因。
      let ur = hash01(seed, hashSalt(i, SAMPLE_LANES.u));
      let vr = hash01(seed, hashSalt(i, SAMPLE_LANES.v));
      if (ur + vr > 1) { ur = 1 - ur; vr = 1 - vr; }
      u = u * (1 - j) + ur * j;
      v = v * (1 - j) + vr * j;
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
    }
    const cw = 1 - u - v;
    const i0 = tri[t * 3], i1 = tri[t * 3 + 1], i2 = tri[t * 3 + 2];
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] =
        verts[i0 * 3 + c] * cw +
        verts[i1 * 3 + c] * u +
        verts[i2 * 3 + c] * v;
    }
  }
  return { positions: out, count, method: 'surface', area: T.total, exact: true };
}

/** 索引化 hash 表面采样（编辑器侧入口） */
export function sampleSurfaceIndexed(geo, density, seed, jitter) {
  return sampleFromTables(surfaceSampleTables(geo, density), seed, jitter);
}

// —— 棱采样（§4.4）：沿网格的棱布点 ——
//
// 与表面采样的关系：套路完全一样（按「尺寸」加权定位 + 索引化 hash 抖动），
// 只是把「面积」换成「棱长」。所以这一节与上面是**同一个文件里的两个兄弟**，
// 公式共享、常量共享，编辑器侧与生成程序侧也就不会漂。
//
// 为什么棱的位置由「序号 → 累计长度」直接定位（而不是 hash 随机选棱）：
// 棱线特效要的是**沿棱均匀**的点。按累计长度均匀取，等长的棱就得到等量的点
// （正二十面体 30 条等长棱 → 每条一样多）；hash 选棱会得到疏密不均的一团。
// 抖动只用来让点沿棱轻微错开，不参与「选哪条棱」。

/** 棱采样所需的三张表（大小只与几何有关，与点数无关） */
export function edgeSampleTables(geo, density) {
  const T = edgeTable(geo);
  const d = Math.max(0.0001, Number(density) || 8);
  const count = T.total > 0 ? Math.max(1, Math.round(T.total * d)) : 0;
  return {
    count,
    ea: T.a,
    eb: T.b,
    cum: T.cum,
    total: T.total,
    verts: geo.positions,
  };
}

/**
 * 按累计长度反查棱（二分；与生成程序里的线性扫描等价）。
 *
 * **注意 `cum` 的口径与面积表不同**：棱表的 `cum` 是从 0 开始的前缀和
 * （长度 = 棱数 + 1，`cum[e]` 是「第 e 条棱之前的总长」），而面积表的 `cum`
 * 是含当前项的累计（`cum[t]` = 前 t+1 个三角形的总面积）。
 * 所以这里要的是「`cum[e] <= target < cum[e+1]` 的那个 e」= 第一个 `cum > target` 的下标减一。
 * 早先照面积表那套写（找第一个 `>=`），结果第一条棱永远选不到、最后一条拿双份，
 * 而生成程序里还会上界溢出读到不存在的棱 → NaN 坐标（测试抓到的）。
 */
function pickEdge(cum, target) {
  const edges = Math.max(1, cum.length - 1);
  let lo = 0;
  let hi = cum.length - 1;   // 第一个 cum > target 的下标
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid + 1; else hi = mid;
  }
  return Math.min(Math.max(lo - 1, 0), edges - 1);
}

/**
 * 从棱表算出点（编辑器侧）。公式与 `edgeSamplerSource()` 生成的程序完全相同。
 *
 * `jitter` 的语义：0 = 严格按序号均匀落在棱上（棱线最干净），
 * 1 = 每点在「自己那一格」内随机（最多偏移半格）。
 */
export function sampleFromEdgeTables(T, seed, jitter) {
  const { ea, eb, cum, total, count, verts } = T;
  const j = Math.min(1, Math.max(0, Number(jitter) || 0));
  const out = new Float32Array(Math.max(0, count) * 3);
  if (!count || !(total > 0) || !ea.length) return { positions: out, count: 0, method: 'edge', area: 0, exact: true };
  for (let i = 0; i < count; i++) {
    const h = hash01(seed, hashSalt(i, SAMPLE_LANES.edge));
    // **运算顺序必须与生成程序逐字一致**：`0.5/count + 1/count*i` 与 `(i+0.5)/count`
    // 在浮点下不是同一个值，而棱等长时目标长度会正好压在累计边界上，
    // 差一个 ulp 就会换一条棱（测试抓到的 0.84 位置偏差）。所以这里照抄程序的写法。
    const frac = 0.5 / count + 1 / count * i + (h - 0.5) * j / count;
    const clamped = Math.min(0.999999999, Math.max(0, frac));
    const target = clamped * total;
    const e = pickEdge(cum, target);
    const a = ea[e], b = eb[e];
    const span = cum[e + 1] - cum[e];
    const t = span > 1e-9 ? Math.min(1, Math.max(0, (target - cum[e]) / span)) : 0;
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] = verts[a * 3 + c] + (verts[b * 3 + c] - verts[a * 3 + c]) * t;
    }
  }
  return { positions: out, count, method: 'edge', area: total, exact: true };
}

/** 索引化 hash 棱采样（编辑器侧入口；`sampling.js` 的 edge 分支走这里） */
export function sampleEdgesIndexed(geo, density, seed, jitter) {
  return sampleFromEdgeTables(edgeSampleTables(geo, density), seed, jitter);
}

// —— 顶点采样（§19）：最简单的一条，点就是顶点本身 ——
//
// 既然顶点表本来就要写进程序（表面/棱采样都写），顶点采样**没有理由烘坐标**：
// 直接把顶点表读出来 spawn 即可。写进程序的数据量与表面采样完全相同。

/** 顶点采样的「表」：就是顶点表本身 */
export function vertexSampleTables(geo) {
  return { count: geo ? geo.vertexCount : 0, verts: geo ? geo.positions : new Float32Array(0) };
}

/** 从顶点表取点（编辑器侧；与 `vertexSamplerSource` 生成的程序逐字对应） */
export function sampleFromVertexTable(T) {
  const out = new Float32Array(T.count * 3);
  for (let i = 0; i < T.count * 3; i++) out[i] = T.verts[i];
  return { positions: out, count: T.count, method: 'vertex', area: 0, exact: true };
}

/** 索引化顶点采样（编辑器侧入口） */
export function sampleVerticesIndexed(geo) {
  return sampleFromVertexTable(vertexSampleTables(geo));
}

/**
 * 生成「在游戏内现算这些顶点」的 pdraw 脚本。
 * 只有顶点表（3·顶点数 个整数），没有任何逐点坐标。
 */
export function vertexSamplerSource(T) {
  const q = VERT_QUANT;
  const consts = [intArray('st_p', Array.from(T.verts, v => Math.round(v * q)))];
  const body = [
    `let st_x = st_p[i * 3] / ${q}`,
    `let st_y = st_p[i * 3 + 1] / ${q}`,
    `let st_z = st_p[i * 3 + 2] / ${q}`,
  ];
  return { consts, body, count: T.count, tableNumbers: T.verts.length };
}

// —— 体素填充（§19）：格点 + 闭式内外判定 ——
//
// 与表面/棱采样的区别：点数不是「按面积/长度算」出来的，而是**格点数**，
// 每个格点还得判一次内外。所以程序里是三重循环 + 一个 if：
// 只有判定为「在里面」（或壳层）的格点才 spawn。
//
// 三个必须两端一致的地方：
//   1. 遍历顺序（iz → iy → ix）——顺序变了，`i` 就没意义，hash 抖动也会错位；
//   2. 抖动只用索引化 hash（不能用 mulberry32，播放端没有位运算符，§19.1）；
//   3. 内外判定用同一套闭式条件（下面的 `insideExpr`）。
//
// 只有能写出闭式判定的图元才走程序化（盒/球/柱/锥/环）；网格与曲线退化成包围盒填充，
// 那条路只能烘坐标——面板与状态表里如实标注。

/** 体素采样的格点表：包围盒 + 每轴格数 + 间距 */
export function voxelSampleTables(geo, density) {
  const b = boundsOf(geo);
  const d = Math.max(0.0001, Number(density) || 8);
  const spacing = 1 / d;
  const n = [0, 1, 2].map(c => Math.max(1, Math.floor((b.max[c] - b.min[c]) / spacing) + 1));
  return {
    min: [b.min[0], b.min[1], b.min[2]],
    max: [b.max[0], b.max[1], b.max[2]],
    n,
    spacing,
    count: n[0] * n[1] * n[2],
    verts: geo.positions,
  };
}

/** 线性格点序号 → 三个分量下标（与 `sampleFromVoxelTables` 的遍历顺序一致） */
function voxelIndex(T, k) {
  const ix = k % T.n[0];
  const iy = Math.floor(k / T.n[0]) % T.n[1];
  const iz = Math.floor(k / (T.n[0] * T.n[1]));
  return [ix, iy, iz];
}

/**
 * 闭式内外判定（编辑器侧）。与生成程序里的条件**逐字对应**。
 * 返回 null 表示这个图元没有闭式判定（网格/曲线）。
 */
export function voxelInsideTest(primitive, params) {
  if (!params) return null;
  if (primitive === 'box') {
    const hx = params.width / 2, hy = params.height / 2, hz = params.depth / 2;
    return (x, y, z) => Math.abs(x) <= hx && Math.abs(y) <= hy && Math.abs(z) <= hz;
  }
  if (primitive === 'uvSphere' || primitive === 'icoSphere') {
    const r2 = params.radius * params.radius;
    return (x, y, z) => x * x + y * y + z * z <= r2;
  }
  if (primitive === 'cylinder') {
    const hy = params.height / 2;
    const r2 = params.radius * params.radius;
    return (x, y, z) => Math.abs(y) <= hy && x * x + z * z <= r2;
  }
  if (primitive === 'cone') {
    const hy = params.height / 2;
    const r = params.radius, h = params.height;
    return (x, y, z) => {
      if (y < -hy || y > hy) return false;
      const f = (y + hy) / h;
      const rr = r * (1 - f);
      return x * x + z * z <= rr * rr;
    };
  }
  if (primitive === 'torus') {
    const R = params.radius, t = params.tube;
    return (x, y, z) => {
      const q = Math.sqrt(x * x + z * z) - R;
      return q * q + y * y <= t * t;
    };
  }
  return null;
}

/**
 * 闭式判定 → 生成程序里的**条件表达式**（只用四则、比较与 `sqrt`/`abs`）。
 * 与 `voxelInsideTest` 必须逐字对应——两边不一致就会出现「预览有、游戏里没有」的点。
 */
export function voxelInsideExpr(primitive, params) {
  if (!params) return null;
  const F3 = (v) => F(v);
  if (primitive === 'box') {
    return `(abs(st_x) <= ${F3(params.width / 2)} && abs(st_y) <= ${F3(params.height / 2)} && abs(st_z) <= ${F3(params.depth / 2)})`;
  }
  if (primitive === 'uvSphere' || primitive === 'icoSphere') {
    const r2 = params.radius * params.radius;
    return `(st_x * st_x + st_y * st_y + st_z * st_z <= ${F3(r2)})`;
  }
  if (primitive === 'cylinder') {
    const hy = params.height / 2, r2 = params.radius * params.radius;
    return `(abs(st_y) <= ${F3(hy)} && st_x * st_x + st_z * st_z <= ${F3(r2)})`;
  }
  if (primitive === 'cone') {
    const hy = params.height / 2, r = params.radius, h = params.height;
    // 与 JS 版同序：先判高度，再算半径比例，最后比平方（先平方后比，避免开方误差）
    return `(abs(st_y) <= ${F3(hy)} && st_x * st_x + st_z * st_z <= ${F3(r * r)} * (1 - (st_y + ${F3(hy)}) / ${F3(h)}) * (1 - (st_y + ${F3(hy)}) / ${F3(h)}))`;
  }
  if (primitive === 'torus') {
    const R = params.radius, t = params.tube;
    return `((sqrt(st_x * st_x + st_z * st_z) - ${F3(R)}) * (sqrt(st_x * st_x + st_z * st_z) - ${F3(R)}) + st_y * st_y <= ${F3(t * t)})`;
  }
  return null;
}

/**
 * 从格点表算出点（编辑器侧；与 `voxelSamplerSource` 逐字对应）。
 * `shellOnly` 时再判一次六个方向的邻居——与程序里那六个条件同序。
 */
export function sampleFromVoxelTables(T, opts = {}) {
  const seed = (Number(opts.seed) | 0) || 0;
  const inside = opts.inside || null;
  const shellOnly = !!opts.shellOnly;
  const sp = T.spacing;
  const out = [];
  for (let k = 0; k < T.count; k++) {
    const [ix, iy, iz] = voxelIndex(T, k);
    const jx = (hash01(seed, hashSalt(k, SAMPLE_LANES.vx)) - 0.5) * sp * 0.9;
    const jy = (hash01(seed, hashSalt(k, SAMPLE_LANES.vy)) - 0.5) * sp * 0.9;
    const jz = (hash01(seed, hashSalt(k, SAMPLE_LANES.vz)) - 0.5) * sp * 0.9;
    const x = Math.min(T.max[0], T.min[0] + ix * sp + jx);
    const y = Math.min(T.max[1], T.min[1] + iy * sp + jy);
    const z = Math.min(T.max[2], T.min[2] + iz * sp + jz);
    if (inside && !inside(x, y, z)) continue;
    if (shellOnly && inside) {
      const near = sp * 1.01;
      const onShell =
        !inside(x + near, y, z) || !inside(x - near, y, z) ||
        !inside(x, y + near, z) || !inside(x, y - near, z) ||
        !inside(x, y, z + near) || !inside(x, y, z - near);
      if (!onShell) continue;
    }
    out.push(x, y, z);
  }
  return { positions: Float32Array.from(out), count: out.length / 3, method: 'voxel', area: 0, exact: !!inside };
}

/** 体素填充（编辑器侧入口） */
export function sampleVoxelIndexed(geo, density, opts = {}) {
  return sampleFromVoxelTables(voxelSampleTables(geo, density), opts);
}

/**
 * 生成「在游戏内现算这些格点」的 pdraw 脚本。
 *
 * 与表面/棱采样不同的地方：**不是每个 i 都产一个点**——格点要先过内外判定。
 * 所以这里除了 `body`（算坐标）还返回 `cond`（该不该 spawn 的条件），
 * 由 `compile.js` 把 spawn 块包进 `if (cond) { … }`。
 *
 * 写进程序的只有包围盒/格数/间距与判定表达式（十几个数），与点数无关。
 */
export function voxelSamplerSource(T, opts = {}) {
  const seed = (Number(opts.seed) | 0) || 0;
  const insideExpr = opts.insideExpr || null;
  const shellOnly = !!opts.shellOnly;
  const sp = T.spacing;
  const L = SAMPLE_LANES;
  // 抖动、遍历顺序必须和 `sampleFromVoxelTables` 一致：k = (iz·n1 + iy)·n0 + ix
  const body = [
    `let st_ix = st_k % ${T.n[0]}`,
    `let st_iy = floor(st_k / ${T.n[0]}) % ${T.n[1]}`,
    `let st_iz = floor(st_k / ${T.n[0] * T.n[1]})`,
    `let st_x = min(${F(T.max[0])}, ${F(T.min[0])} + st_ix * ${F(sp)} + (hash(${seed}, st_k * ${HASH_LANES} + ${L.vx}) - 0.5) * ${F(sp * 0.9)})`,
    `let st_y = min(${F(T.max[1])}, ${F(T.min[1])} + st_iy * ${F(sp)} + (hash(${seed}, st_k * ${HASH_LANES} + ${L.vy}) - 0.5) * ${F(sp * 0.9)})`,
    `let st_z = min(${F(T.max[2])}, ${F(T.min[2])} + st_iz * ${F(sp)} + (hash(${seed}, st_k * ${HASH_LANES} + ${L.vz}) - 0.5) * ${F(sp * 0.9)})`,
  ];
  if (!insideExpr) {
    // 没有闭式判定（网格/曲线）：退化成包围盒填充。调用方据此把 exact 标成 false。
    return { consts: [], body, cond: null, count: T.count, exact: false, tableNumbers: 0 };
  }
  let cond = insideExpr;
  if (shellOnly) {
    // 六个方向只要有一个邻居在外面就算壳层。表达式是**文本替换**出来的
    // （脚本语言不能把条件当值传递），所以每个方向都要把坐标整体换一遍。
    const near = F(sp * 1.01);
    const shift = (dx, dy, dz) => insideExpr
      .replace(/st_x/g, `(st_x + ${dx})`)
      .replace(/st_y/g, `(st_y + ${dy})`)
      .replace(/st_z/g, `(st_z + ${dz})`);
    cond = `(${insideExpr} && (!${shift(near, 0, 0)} || !${shift(-near, 0, 0)}`
      + ` || !${shift(0, near, 0)} || !${shift(0, -near, 0)}`
      + ` || !${shift(0, 0, near)} || !${shift(0, 0, -near)}))`;
  }
  return { consts: [], body, cond, count: T.count, exact: true, tableNumbers: 0 };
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
  const triCount = T.cols.length;
  const q = VERT_QUANT;
  // 表名前缀可替换：图的编译用 gp_*，这里用 st_*。**公式只有这一份**（见下）。
  const pre = opts.prefix || 'st';
  const idx = opts.idxExpr || 'i';
  const N = (suffix) => pre + '_' + suffix;
  // 调用方已经声明过的表不要再声明一遍（图的几何节点已发过 gp_p / gp_tri）
  const skip = new Set(opts.skipConsts || []);

  const consts = [];
  if (!skip.has('p')) {
    // `|| 0` 把 -0 归一成 0：量化表里出现 -0 时，解码回来是 +0，
    // 往返自检会用 Object.is 报「expected +0 to be -0」（数值没错，但比较不等）
    consts.push(intArray(N('p'), Array.from(T.verts, v => Math.round(v * q) || 0)));
  }
  if (!skip.has('tri')) consts.push(intArray(N('tri'), T.tri));
  // 每三角形的起始序号与格点规模：规则点阵靠这三张表（大小只与几何有关、与点数无关）
  if (!skip.has('cumN')) consts.push(intArray(N('cumN'), T.cumN));
  if (!skip.has('ncols')) consts.push(intArray(N('ncols'), T.cols));
  if (!skip.has('nrows')) consts.push(intArray(N('nrows'), T.rows));

  const body = [];
  // **本函数是表面采样公式的唯一实现**：graph-compile 也调它，只换表名前缀（gp_）、
  // 序号表达式（state.idx）与「哪几张表我已经有」（skipConsts）。早先图那边自己抄了一份，
  // 改采样时一处改一处没改，「图求值 vs 编译结果逐点一致」全线挂掉。
  // 反查三角形：cumN 是每三角形**起始序号**的前缀表，线性扫描答案唯一（与编辑器侧同一判据）
  body.push('let st_t = 0');
  body.push(`while (st_t < ${Math.max(0, triCount - 1)} && ${N('cumN')}[st_t + 1] <= ${idx}) { st_t = st_t + 1 }`);
  body.push(`let st_k = ${idx} - ${N('cumN')}[st_t]`);
  body.push(`let st_cc = ${N('ncols')}[st_t]`);
  body.push(`let st_rr = ${N('nrows')}[st_t]`);
  body.push('if (st_cc < 1) { st_cc = 1 }');
  body.push('if (st_rr < 1) { st_rr = 1 }');
  // 三角形内的**格点**位置（规则排布）；越界镜像折回，两个端点都铺满整个三角形
  body.push('let st_u = ((st_k % st_cc) + 0.5) / st_cc');
  body.push('let st_v = (floor(st_k / st_cc) + 0.5) / st_rr');
  body.push('if (st_u + st_v > 1) { st_u = 1 - st_u; st_v = 1 - st_v }');
  if (jitter > 0) {
    body.push(`let st_ur = hash(${seed}, ${idx} * ${HASH_LANES} + ${SAMPLE_LANES.u})`);
    body.push(`let st_vr = hash(${seed}, ${idx} * ${HASH_LANES} + ${SAMPLE_LANES.v})`);
    body.push('if (st_ur + st_vr > 1) { st_ur = 1 - st_ur; st_vr = 1 - st_vr }');
    body.push(`st_u = st_u * ${F(1 - jitter)} + st_ur * ${F(jitter)}`);
    body.push(`st_v = st_v * ${F(1 - jitter)} + st_vr * ${F(jitter)}`);
    body.push('if (st_u + st_v > 1) { st_u = 1 - st_u; st_v = 1 - st_v }');
  }
  body.push('let st_cw = 1 - st_u - st_v');
  body.push(`let st_i0 = ${N('tri')}[st_t * 3]`);
  body.push(`let st_i1 = ${N('tri')}[st_t * 3 + 1]`);
  body.push(`let st_i2 = ${N('tri')}[st_t * 3 + 2]`);
  // 三个轴各算一次插值（脚本语言不能对取回来的 vec 取索引，所以逐分量写）
  const PA = N('p');
  // `addX/addY/addZ`：多摆放合并时加上「本次摆放的中心」（见 compile.js 的 placements）。
  // 不给就是空串，位置行与原来逐字节相同。
  const ax = opts.addX ? ` + ${opts.addX}` : '';
  const ay = opts.addY ? ` + ${opts.addY}` : '';
  const az = opts.addZ ? ` + ${opts.addZ}` : '';
  body.push(`let st_x = (${PA}[st_i0 * 3] * st_cw + ${PA}[st_i1 * 3] * st_u + ${PA}[st_i2 * 3] * st_v) / ${q}${ax}`);
  body.push(`let st_y = (${PA}[st_i0 * 3 + 1] * st_cw + ${PA}[st_i1 * 3 + 1] * st_u + ${PA}[st_i2 * 3 + 1] * st_v) / ${q}${ay}`);
  body.push(`let st_z = (${PA}[st_i0 * 3 + 2] * st_cw + ${PA}[st_i1 * 3 + 2] * st_u + ${PA}[st_i2 * 3 + 2] * st_v) / ${q}${az}`);

  return {
    consts,
    body,
    count: T.count,
    tableNumbers: T.tri.length + T.cumN.length + T.cols.length + T.rows.length + T.verts.length,
  };
}

/**
 * 生成「在游戏内现算这些棱采样点」的 pdraw 脚本。
 *
 * 与 `surfaceSamplerSource` 同样的约束：只用 `hash` / 四则与比较 / 数组下标；
 * 写进程序的只有**棱表与累计长度表**（2·棱数 + 棱数 + 顶点表），
 * 大小只与几何有关、与点数无关。
 *
 * @param {object} T edgeSampleTables 的结果
 * @param {object} [opts] { seed, jitter }
 * @returns {{consts:string[], body:string[], count:number}}
 */
export function edgeSamplerSource(T, opts = {}) {
  const seed = (opts.seed | 0) || 0;
  const jitter = Math.min(1, Math.max(0, Number(opts.jitter) || 0));
  const q = VERT_QUANT;
  // **最后一条棱的下标**（棱数 − 1）。写成 cum.length − 1 就会读到不存在的棱。
  const last = Math.max(0, T.ea.length - 1);
  // 棱表与累计长度用**双精度精确字面量**（17 位有效数字可无损往返）。
  // 面积表那边 8 位就够（无理数面积几乎不会正好压在边界上），但**棱等长时目标长度会
  // 正好落在累计边界上**：8 位舍入会让程序与编辑器选中相邻的两条棱（实测差半个棱长）。
  const exact = (v) => String(Number(v.toPrecision(17)));

  const consts = [
    // `|| 0` 把 -0 归一成 0：量化表里出现 -0 时，解码回来是 +0，
    // 往返自检会用 Object.is 报「expected +0 to be -0」（数值没错，但比较不等）
    intArray('st_p', Array.from(T.verts, v => Math.round(v * q) || 0)),
    intArray('st_ea', T.ea),
    intArray('st_eb', T.eb),
    intArray('st_cum', T.cum.map(exact)),
  ];

  const body = [];
  // 位置沿「整条折线的累计长度」均匀取（半格偏移），抖动只在本格内偏移——
  // 与 `sampleFromEdgeTables` 逐字对应。棱的选取**不用随机**：等长的棱要拿到等量的点。
  body.push(`let st_frac = ${F(0.5)} / ${T.count} + ${F(1)} / ${T.count} * i`);
  if (jitter > 0) {
    body.push(`let st_h = hash(${seed}, i * ${HASH_LANES} + ${SAMPLE_LANES.edge})`);
    body.push(`let st_frac2 = st_frac + (st_h - 0.5) * ${F(jitter)} / ${T.count}`);
  } else {
    body.push('let st_frac2 = st_frac');
  }
  body.push(`if (st_frac2 < 0) { st_frac2 = 0 }`);
  body.push(`if (st_frac2 > 0.999999999) { st_frac2 = 0.999999999 }`);
  body.push(`let st_target = st_frac2 * ${exact(T.total)}`);
  // 反查棱：`cum` 是从 0 开始的前缀和，所以「推进到下一个边界仍 ≤ 目标」为止。
  // 上界必须是**最后一条棱的下标**（棱数 − 1），不是 cum 的末位下标——
  // 写成 cum.length − 1 会让 st_ea[棱数] 读到越界值，位置变成 NaN。
  body.push('let st_e = 0');
  body.push(`while (st_e < ${last} && st_cum[st_e + 1] <= st_target) { st_e = st_e + 1 }`);
  body.push('let st_a = st_ea[st_e]');
  body.push('let st_b = st_eb[st_e]');
  body.push(`let st_span = st_cum[st_e + 1] - st_cum[st_e]`);
  body.push(`let st_t = 0`);
  body.push(`if (st_span > 0.000000001) { st_t = (st_target - st_cum[st_e]) / st_span }`);
  body.push('if (st_t < 0) { st_t = 0 }');
  body.push('if (st_t > 1) { st_t = 1 }');
  body.push(`let st_x = (st_p[st_a * 3] + (st_p[st_b * 3] - st_p[st_a * 3]) * st_t) / ${q}`);
  body.push(`let st_y = (st_p[st_a * 3 + 1] + (st_p[st_b * 3 + 1] - st_p[st_a * 3 + 1]) * st_t) / ${q}`);
  body.push(`let st_z = (st_p[st_a * 3 + 2] + (st_p[st_b * 3 + 2] - st_p[st_a * 3 + 2]) * st_t) / ${q}`);

  return { consts, body, count: T.count, tableNumbers: T.ea.length * 2 + T.cum.length + T.verts.length };
}
