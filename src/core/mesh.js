// 可编辑网格：**焊接顶点 + 多边形面**（以四边面为主），以及建立在其上的一批网格算子。
//
// ## 为什么需要这一层
//
// 物体现有的几何是**三角形汤**：`geometry-primitives.js` 每张面各生成一份独立顶点，
// 没有边表、没有面表、没有邻接。而「挤出 / 内插面 / 倒角 / 环切 / 切割」这些算子
// **全都要求面拓扑**——只在点云上挪点永远做不出来（这正是用户报的「编辑模式里没有顶点的概念」）。
//
// ## 表示
//
// ```js
// { positions: Float64Array(3n), faces: number[][] }   // faces[i] = 顶点下标环，长度 ≥ 3
// ```
//
// - 顶点是**焊接**的：同一个位置只有一个下标（`meshFromGeometry` 负责焊接）。
// - 面是**多边形**：四边面优先，圆柱/圆锥的盖这类是 n 边形；三角形也允许。
// - 环的方向一致（右手定则，法线朝外）——三角化与法线都依赖它。
//
// ## 为什么全是纯函数
//
// 「输入 mesh → 返回新 mesh，绝不改入参」有两个直接好处：
//   1. 能在 Node 下裸测（这个文件不 import three、不碰 DOM）；
//   2. 能直接喂给撤销栈（`cmdSetObjectField(id, { editMesh })` 的 before/after 就是两份 mesh）。
//
// 内部一律用 `{positions, faces}`，导出时用 `meshToTriangles()` 变成采样/导出链路认识的
// `{positions, indices, vertexCount, triangleCount}`。

/** 顶点焊接的容差：位置量化到 1e-6 后完全相同才算同一个点 */
const WELD_EPS = 1e-6;
/** 判定「共面」的法线夹角容差（弧度）：小于它才把两个面合并成一个多边形 */
const COPLANAR_EPS = 1e-4;

// —— 基础构造与查询 ——

/** 由位置数组与面表建一个网格（面表会被复制） */
export function makeMesh(positions, faces) {
  return {
    positions: positions instanceof Float64Array ? positions : new Float64Array(positions),
    faces: faces.map(f => f.slice()),
  };
}

export function cloneMesh(m) {
  return { positions: new Float64Array(m.positions), faces: m.faces.map(f => f.slice()) };
}

export function vertexCount(m) { return m.positions.length / 3; }

export function vertexAt(m, i) {
  return [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]];
}

export function faceCenter(m, f) {
  const c = [0, 0, 0];
  for (const v of f) { c[0] += m.positions[v * 3]; c[1] += m.positions[v * 3 + 1]; c[2] += m.positions[v * 3 + 2]; }
  return c.map(x => x / f.length);
}

export function faceNormal(m, f) {
  // Newell 法：对任意平面多边形都稳定（三角形、n 边形、略有误差的近似平面都行）
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < f.length; i++) {
    const a = f[i], b = f[(i + 1) % f.length];
    const ax = m.positions[a * 3], ay = m.positions[a * 3 + 1], az = m.positions[a * 3 + 2];
    const bx = m.positions[b * 3], by = m.positions[b * 3 + 1], bz = m.positions[b * 3 + 2];
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export function faceArea(m, f) {
  // 以第一个顶点为扇心的三角形面积和
  let area = 0;
  const p0 = vertexAt(m, f[0]);
  for (let i = 1; i + 1 < f.length; i++) {
    const p1 = vertexAt(m, f[i]), p2 = vertexAt(m, f[i + 1]);
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return area;
}

/** 无向边的规范键：小下标在前，`"a:b"` */
export function edgeKey(a, b) { return a < b ? a + ':' + b : b + ':' + a; }
export function parseEdgeKey(k) { const [a, b] = k.split(':'); return [Number(a), Number(b)]; }

/** 全部去重边 → `[{ key, a, b }]`（按 key 排序，保证确定性） */
export function meshEdges(m) {
  const set = new Map();
  for (const f of m.faces) {
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      if (a === b) continue;
      const k = edgeKey(a, b);
      if (!set.has(k)) set.set(k, { key: k, a: Math.min(a, b), b: Math.max(a, b) });
    }
  }
  return [...set.values()].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

/** 边 → 相邻面下标（一个边最多两个面；>2 说明网格非流形，算子会按「取前两个」处理） */
export function edgeFaceMap(m) {
  const map = new Map();
  m.faces.forEach((f, fi) => {
    for (let i = 0; i < f.length; i++) {
      const k = edgeKey(f[i], f[(i + 1) % f.length]);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(fi);
    }
  });
  return map;
}

/** 顶点 → 相邻面下标 */
export function vertexFaceMap(m) {
  const map = new Map();
  m.faces.forEach((f, fi) => { for (const v of f) { if (!map.has(v)) map.set(v, []); map.get(v).push(fi); } });
  return map;
}

/** 顶点 → 相邻边键 */
export function vertexEdgeMap(m) {
  const map = new Map();
  for (const e of meshEdges(m)) {
    if (!map.has(e.a)) map.set(e.a, []);
    if (!map.has(e.b)) map.set(e.b, []);
    map.get(e.a).push(e.key);
    map.get(e.b).push(e.key);
  }
  return map;
}

/** 点是否在面的环里 */
function faceIndexOfVertex(f, v) { return f.indexOf(v); }

/**
 * 把两个共享一条边的面合并成一个多边形（共面且形状简单时）。
 * 返回合并后的环，或 null 表示不能合并。
 */
function mergeTwoFaces(m, f1, f2) {
  // 找共享边（有向方向相反）
  let shared = null;
  for (let i = 0; i < f1.length && !shared; i++) {
    const a = f1[i], b = f1[(i + 1) % f1.length];
    for (let j = 0; j < f2.length; j++) {
      const c = f2[j], d = f2[(j + 1) % f2.length];
      if (a === d && b === c) { shared = { i, j }; break; }
    }
  }
  if (!shared) return null;
  // 共面？
  const n1 = faceNormal(m, f1), n2 = faceNormal(m, f2);
  if (1 - (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) > COPLANAR_EPS) return null;
  // 合并：从 f1 的共享边起点出发，走完 f1 剩下的边，再走 f2 除共享边的全部边
  const out = [];
  for (let k = 1; k <= f1.length; k++) out.push(f1[(shared.i + k) % f1.length]);
  for (let k = 2; k <= f2.length - 1; k++) out.push(f2[(shared.j + k) % f2.length]);
  // 去掉重复/退化顶点
  const clean = [];
  for (const v of out) if (clean.length === 0 || clean[clean.length - 1] !== v) clean.push(v);
  while (clean.length > 1 && clean[0] === clean[clean.length - 1]) clean.pop();
  if (clean.length < 3) return null;
  if (new Set(clean).size !== clean.length) return null;   // 自交/重复顶点 → 不合并
  return clean;
}

/**
 * 反复合并共面相邻面，把三角形汤（或扇形细分）收成**多边形**。
 *
 * 这是「三角形的立方体」变成「6 个四边面」的那一步：立方体每张面由两个共面三角形组成，
 * 合并后就是 Blender 里那个四边面；圆柱盖的三角扇合并成一个 n 边形。
 */
export function mergeCoplanar(m) {
  const faces = m.faces.map(f => f.slice());
  let merged = true;
  while (merged) {
    merged = false;
    // 建边 → 面 的索引（每次循环重建，合并会改变邻接）
    const ef = new Map();
    faces.forEach((f, fi) => {
      for (let i = 0; i < f.length; i++) {
        const k = edgeKey(f[i], f[(i + 1) % f.length]);
        if (!ef.has(k)) ef.set(k, []);
        ef.get(k).push(fi);
      }
    });
    const keys = [...ef.keys()].sort();
    const consumed = new Set();
    for (const k of keys) {
      const list = ef.get(k);
      if (list.length !== 2) continue;
      const [i, j] = list;
      if (consumed.has(i) || consumed.has(j) || i === j) continue;
      const ring = mergeTwoFaces(m, faces[i], faces[j]);
      if (!ring) continue;
      faces[i] = ring;
      faces[j] = null;
      consumed.add(i); consumed.add(j);
      merged = true;
    }
    if (merged) {
      const next = faces.filter(Boolean);
      faces.length = 0;
      faces.push(...next);
    }
  }
  return { positions: new Float64Array(m.positions), faces };
}

/**
 * 由「三角形汤」生成焊接的网格。几何（图元）与网格资产都走这条路。
 *
 * 步骤：量化位置 → 焊接 → 丢掉退化三角形 → 合并共面面。
 * @param {{positions:ArrayLike<number>, indices:ArrayLike<number>}} geometry
 * @param {{merge?:boolean}} [opts] `merge:false` 只焊接、不合并共面（保留三角形面）
 */
export function meshFromGeometry(geometry, opts = {}) {
  const src = geometry.positions;
  const idx = geometry.indices || [];
  const q = 1 / WELD_EPS;
  const map = new Map();
  const verts = [];
  const remap = new Int32Array(src.length / 3);
  for (let i = 0; i < remap.length; i++) {
    const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
    const key = Math.round(x * q) + ',' + Math.round(y * q) + ',' + Math.round(z * q);
    let v = map.get(key);
    if (v === undefined) {
      v = verts.length / 3;
      map.set(key, v);
      // 用**第一个**出现的坐标做代表，保证与输入逐位一致（量化只用于判同）
      verts.push(x, y, z);
    }
    remap[i] = v;
  }
  const faces = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
    if (a === b || b === c || a === c) continue;   // 退化
    faces.push([a, b, c]);
  }
  const mesh = { positions: new Float64Array(verts), faces };
  return opts.merge === false ? mesh : mergeCoplanar(mesh);
}

/**
 * 网格 → 三角形表（采样/导出链路认识的形状）。
 * n 边形按**扇形三角化**（与几何生成里一直用的写法一致，保证面积与朝向不变）。
 */
export function meshToTriangles(m) {
  const indices = [];
  for (const f of m.faces) {
    for (let i = 1; i + 1 < f.length; i++) indices.push(f[0], f[i], f[i + 1]);
  }
  const positions = new Float32Array(m.positions);
  const out = new Uint32Array(indices);
  return { positions, indices: out, vertexCount: positions.length / 3, triangleCount: out.length / 3 };
}

/** 统计（面板要显示「N 顶点 / M 面」） */
export function meshStats(m) {
  let tris = 0;
  let quads = 0;
  let ngons = 0;
  for (const f of m.faces) {
    if (f.length === 3) tris++;
    else if (f.length === 4) quads++;
    else ngons++;
  }
  return { vertices: vertexCount(m), faces: m.faces.length, edges: meshEdges(m).length, tris, quads, ngons };
}

// —— 内部工具：追加顶点/面（算子共用） ——

function pushVertex(m, p) {
  const n = m.positions.length / 3;
  const next = new Float64Array(m.positions.length + 3);
  next.set(m.positions);
  next[m.positions.length] = p[0];
  next[m.positions.length + 1] = p[1];
  next[m.positions.length + 2] = p[2];
  m.positions = next;
  return n;
}

function norm3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len < 1e-12 ? [0, 0, 0] : [v[0] / len, v[1] / len, v[2] / len];
}
function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function mul3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

/**
 * 面环在顶点 v 处的**内移向量**（用于内插面与倒角的「往里缩」）。
 *
 * 返回 `normalize(prev−v) + normalize(next−v)`——**长度不是 1**，而是 `1/cos(θ/2)`
 * （θ 是两条邻边的夹角）。这是刻意的：把「离每条邻边 `amount`」这个要求，
 * 换成「沿角平分线移动 `amount × 本向量`」，直角处正好是 `amount × √2`。
 * 早先这里返回了单位向量，于是实际偏移变成 `amount × cos(θ/2)`（直角时只有 0.707 倍），
 * 内插出来的面比预期大——第 62 轮实测面积 0.737 而预期 0.64。
 *
 * v 不在面里返回 null；两条邻边成平角时也返回 null（没有明确的内侧方向）。
 */
export function faceCornerInsetDir(m, f, v) {
  const i = faceIndexOfVertex(f, v);
  if (i < 0) return null;
  const n = f.length;
  const p = vertexAt(m, v);
  const prev = vertexAt(m, f[(i - 1 + n) % n]);
  const next = vertexAt(m, f[(i + 1) % n]);
  const d1 = norm3(sub3(prev, p));
  const d2 = norm3(sub3(next, p));
  const bis = add3(d1, d2);
  const len = Math.hypot(bis[0], bis[1], bis[2]);
  if (len < 1e-9) return null;                 // 平角：没有明确的内侧方向
  return bis;                                  // 故意不归一化，见上
}

/** 多边形是否凸（用于合并面的合法性判定与部分算子） */
export function isConvexFace(m, f) {
  if (f.length < 4) return true;
  const n = faceNormal(m, f);
  for (let i = 0; i < f.length; i++) {
    const a = vertexAt(m, f[i]);
    const b = vertexAt(m, f[(i + 1) % f.length]);
    const c = vertexAt(m, f[(i + 2) % f.length]);
    const cr = cross3(sub3(b, a), sub3(c, b));
    if (dot3(cr, n) < -1e-9) return false;
  }
  return true;
}

// —— 算子 ——
//
// 约定：全部 `(mesh, ...) → mesh`（不改入参）。需要告诉调用方「新生成的面/点在哪」的，
// 返回 `{ mesh, newFaces, newVerts }`，方便 UI 在算子之后自动选中新面（Blender 也是这样）。

/**
 * 挤出选中的面：沿 `delta` 平移一份新面，并在区域边界上补一圈侧壁。
 *
 * @param {object} mesh
 * @param {number[]} faceIdx 选中的面下标
 * @param {{delta:number[]}} opts `delta` 是局部的平移向量
 *        （沿轴挤出就是 `[d,0,0]`，自由挤出由调用方按视角算出来）。
 * @returns {{mesh:object, newFaces:number[], newVerts:number[]}}
 */
/**
 * 一组面的平均法线（逐面归一化后相加再归一化）。
 *
 * 逐面归一化是刻意的：不归一化的话，面积大的面会把方向拽过去——用户选了两块相邻面挤出时，
 * 想要的通常是「整体朝哪边」而不是「哪块大听哪块」。退化（长度≈0，例如两个朝向相反的面）
 * 时退回 +Y，绝不返回 NaN。
 */
function averageFaceNormal(m, faceIdx) {
  let n = [0, 0, 0];
  for (const fi of faceIdx) {
    const f = m.faces[fi];
    if (!f || f.length < 3) continue;
    const fn = faceNormal(m, f);
    n = [n[0] + fn[0], n[1] + fn[1], n[2] + fn[2]];
  }
  const len = Math.hypot(n[0], n[1], n[2]);
  if (!(len > 1e-9)) return [0, 1, 0];
  return [n[0] / len, n[1] / len, n[2] / len];
}

/**
 * 区域挤出：把选中面整体抬起 `delta`，沿**区域边界**补侧壁（内部边不补，与 Blender 一致）。
 *
 * `opts.delta` 既接受**向量** `[dx,dy,dz]`，也接受**标量**（沿选中面的平均法线走这么多）——
 * 标量这条是给「算子参数模态」用的（用户拖出来的就是一个数），
 * 早先只认数组，传标量时会静默算出 NaN（`delta[0]` 是 undefined，顶点全变 NaN）。
 */
export function extrudeFaces(mesh, faceIdx, opts = {}) {
  const m = cloneMesh(mesh);
  const raw = opts.delta == null ? [0, 0, 0] : opts.delta;
  const sel = [...new Set(faceIdx)].filter(i => i >= 0 && i < m.faces.length);
  // 标量 delta = 沿选中面的平均法线走这么多（给算子参数模态用，见上面的注释）
  const delta = (typeof raw === 'number' || typeof raw === 'string')
    ? averageFaceNormal(m, sel).map(v => v * Number(raw))
    : raw;
  if (!sel.length) return { mesh: m, newFaces: [], newVerts: [] };

  // 边界边：只被「一个选中面」用到的边（区域挤出时内部边不生成侧壁，这是挤出选区与
  // 逐面挤出的区别，也正是 Blender 的行为）
  const edgeCount = new Map();
  for (const fi of sel) {
    const f = m.faces[fi];
    for (let i = 0; i < f.length; i++) {
      const k = edgeKey(f[i], f[(i + 1) % f.length]);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }

  // 选中面的每个顶点复制一份（同一顶点被多个选中面共用时只复制一次 → 区域是连着的）
  const vmap = new Map();
  const newVerts = [];
  for (const fi of sel) {
    for (const v of m.faces[fi]) {
      if (vmap.has(v)) continue;
      const p = vertexAt(m, v);
      const nv = pushVertex(m, [p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]]);
      vmap.set(v, nv);
      newVerts.push(nv);
    }
  }
  const newFaces = [];
  for (const fi of sel) {
    const f = m.faces[fi];
    const moved = f.map(v => vmap.get(v));
    m.faces[fi] = moved;                        // 原面被「抬起来」
    newFaces.push(fi);
    // 侧壁：区域边界上的每条边补一个四边形
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      const k = edgeKey(a, b);
      if (edgeCount.get(k) !== 1) continue;     // 内部边
      const q = [a, b, vmap.get(b), vmap.get(a)];
      if (new Set(q).size < 3) continue;
      newFaces.push(m.faces.length);
      m.faces.push(q);
    }
  }
  return { mesh: m, newFaces, newVerts };
}

/**
 * 内插面：在每个选中面内部缩出一圈新的边，原面被 n 个侧四边形 + 中心面替换。
 * 逐面独立（Blender 的 Individual 内插）；区域式内插要先把选区的外轮廓求出来，见 §7.1.3 的待办。
 */
export function insetFaces(mesh, faceIdx, opts = {}) {
  const m = cloneMesh(mesh);
  const amount = Number(opts.amount) || 0;
  const sel = [...new Set(faceIdx)].filter(i => i >= 0 && i < m.faces.length);
  if (!sel.length || amount <= 0) return { mesh: m, newFaces: [], newVerts: [] };

  const newFaces = [];
  const newVerts = [];
  for (const fi of sel) {
    const f = m.faces[fi];
    const inner = f.map((v) => {
      const dir = faceCornerInsetDir(m, f, v);
      const p = vertexAt(m, v);
      const q = dir ? add3(p, mul3(dir, amount)) : p;
      const nv = pushVertex(m, q);
      newVerts.push(nv);
      return nv;
    });
    // 中心面（保持原朝向）
    m.faces[fi] = inner;
    newFaces.push(fi);
    // 四周的环
    for (let i = 0; i < f.length; i++) {
      const j = (i + 1) % f.length;
      const q = [f[i], f[j], inner[j], inner[i]];
      if (new Set(q).size < 3) continue;
      newFaces.push(m.faces.length);
      m.faces.push(q);
    }
  }
  return { mesh: m, newFaces, newVerts };
}

/**
 * 倒角（**顶点倒角**，Blender 的 Bevel Vertices）：把每个选中的顶点切掉，形成一个斜切面。
 *
 * 构造：
 *   1. 顶点 v 的**每个**相邻面里，把 v 换成一个「斜接点」——沿该面的内角平分线内移 `amount`
 *      （`faceCornerInsetDir` 的长度已含 1/cos(θ/2)，所以到两条邻边的距离正好是 `amount`）；
 *   2. 每条以 v 为一端的边 (v,z)：补一个三角形（两侧面各自的斜接点 + z）——切开之后
 *      那条边在两侧面里变成了两条不同的边，这个三角形正好把它们缝上；
 *   3. v 的盖面：把绕 v 一圈的斜接点按环形顺序连成多边形。立方体的一个角是三角形。
 *
 * 与 `bevelEdges`（边倒角）的关系：两者是不同的形状，别互相替代——
 * 这里**只动选中顶点的角**（远端顶点不动，所以远端是三角形）；
 * `bevelEdges` 会连远端的角一起切（远端也是四边形）。哪个更合适取决于用户选的是点还是边。
 *
 * @param {number[]} verts 选中的顶点下标
 * @param {{amount:number}} opts
 * @returns {{mesh, newFaces}}
 */
export function bevelVertices(mesh, verts, opts = {}) {
  const m = cloneMesh(mesh);
  const amount = Number(opts.amount) || 0;
  const sel = [...new Set(verts)].filter(v => v >= 0 && v < vertexCount(m));
  if (!sel.length || amount <= 0) return { mesh: m, newFaces: [] };

  const vf = vertexFaceMap(m);
  const ef = edgeFaceMap(m);

  // ① 每个 (面, 顶点) 的斜接点
  const corner = new Map();
  const cornerOf = (fi, v) => corner.get(fi + ':' + v);
  for (const v of sel) {
    const faces = vf.get(v) || [];
    if (!faces.length) continue;
    for (const fi of faces) {
      const f = m.faces[fi];
      const dir = faceCornerInsetDir(m, f, v);
      if (!dir) continue;
      const p = vertexAt(m, v);
      corner.set(fi + ':' + v, pushVertex(m, add3(p, mul3(dir, amount))));
    }
  }

  const newFaces = [];
  // 面里的顶点替换（顶点消失后由 compactMesh 收掉）
  m.faces = m.faces.map((f, fi) => f.map(v => cornerOf(fi, v) ?? v));

  // ② 每条以选中顶点为一端的边：把切开后错位的两条边缝上。
  //    另一端**也**被倒角 → 缝一个四边形（这正好就是那条边的斜面）；
  //    另一端没被倒角 → 缝一个三角形（它还在，两侧面的斜接点与它相连）。
  //    邻接表用**替换之前**建的 ef：m.faces 已经换过角点了，按它找边会拿到新顶点。
  const selSet = new Set(sel);
  // 每条边只能缝一次：**按边**遍历（早先按顶点遍历、每条边被两个端点各访问一次，
  // 于是同一个四边形被生成了两遍，边上就挂了 3 个面——非流形，但不报错）。
  const stitchEdges = new Map();
  for (const [k, list] of ef) {
    const [a, b] = parseEdgeKey(k);
    if (selSet.has(a) || selSet.has(b)) stitchEdges.set(k, list);
  }
  for (const [k, list] of stitchEdges) {
    const [a, b] = parseEdgeKey(k);
    const v = selSet.has(a) ? a : b;                         // 选中端（另一端可能也选中）
    const z = v === a ? b : a;
    if (list.length !== 2) continue;                         // 边界边：没有两侧面，跳过
    const [f1, f2] = list;
    const p1 = cornerOf(f1, v), p2 = cornerOf(f2, v);
    if (p1 === undefined || p2 === undefined) continue;
    let face;
    if (selSet.has(z)) {
      const q1 = cornerOf(f1, z), q2 = cornerOf(f2, z);
      if (q1 === undefined || q2 === undefined) continue;
      face = dedupeRing([p1, q1, q2, p2]);
    } else {
      face = dedupeRing([p1, z, p2]);
    }
    if (face.length < 3) continue;
    newFaces.push(m.faces.length);
    m.faces.push(orientFace(m, face, avgNormal(m, [f1, f2])));
  }

  // ③ 每个选中顶点的盖面：绕它一圈的斜接点
  for (const v of sel) {
    const faces = vf.get(v) || [];
    if (!faces.length) continue;
    const ring = orderFaceFan(m, v, faces);
    const loop = dedupeRing(ring.map(fi => cornerOf(fi, v)));
    if (loop.length < 3 || loop.some(x => x === undefined)) continue;
    const oriented = orientFace(m, loop, avgNormal(m, ring));
    if (oriented.length < 3) continue;
    newFaces.push(m.faces.length);
    m.faces.push(oriented);
  }

  return { mesh: compactMesh(m), newFaces };
}

/**
 * 倒角（**边倒角 / 斜切一条边**，Blender 的 Bevel Edges）：把选中的每条边换成一个斜面。
 *
 * ## 构造（逐条边算「角点列表」，所以远端与邻面都能正确缝合）
 *
 * 设选中边 e = (a,b)，两侧面为 f1、f2：
 *
 * 1. **边内移**：把 e 在 f1 内向面内平移 `amount` → a1、b1；在 f2 内同理 → a2、b2。
 * 2. **角点列表**：每个受影响的 (面, 顶点) 得到**一个列表**（不是单个点），
 *    按该面在顶点处的两条邻边分情况：
 *      - 两条邻边都是选中边 → 一个**斜接点**（内角平分线，`faceCornerInsetDir`）；
 *      - 只有一条是选中边   → 一个**偏移点**（该边在此面的面内法线方向内移 `amount`）；
 *      - 都不是            → **两个点**：沿环往两侧走，各自找到最近的一条选中边，
 *                            取它在该面上的偏移点。这两个点之间就是被切掉的角。
 *    第三种情形正是「只斜切一条边」的关键：**端面在这里变成五边形**（Blender 同此）。
 * 3. **面环重建**：把每个面里的 v 换成它的角点列表（列表长度 = 该顶点在该面里贡献的顶点数）。
 * 4. **斜面**：每条选中边一个四边形（两侧面各自的偏移点相连）。
 * 5. **缝合三角形**：对每个「非选中边 (v,q)」，比较两侧面**贴着这条边**的角点；
 *    不同就补一个三角形 (c1, q, c2)。倒角一整圈边（顶点处两条边被选中）时这一步是必需的，
 *    否则会沿那条没被选中的边裂开。
 * 6. **盖面**：当一个顶点的所有相邻面都至少有一条选中边时才需要（环/全集倒角），
 *    把绕该点一圈的角点按环形顺序连起来（立方体全部 12 条边 → 8 个角各一个三角形）。
 *
 * ## 实现上最容易错的两处（都踩过）
 *
 * - **拓扑查询必须用「重建前」的面表**：第 3 步之后 `m.faces` 里已经没有原顶点了，
 *   再拿它做 `faceIndexOfVertex` / 找邻边 / 排面环都会静默失败（返回 -1 → 该步骤什么都不做）。
 *   所以下面所有拓扑查询走 `om`（`faces` 是原表、`positions` 是当前的）。
 * - **角点列表要两遍算**：中间面的两个点来自「最近的有选中边的面」，一遍算时那个面可能还没算到。
 *
 * @param {string[]} edgeKeys 选中的边（`edgeKey(a,b)` 的格式）
 * @param {{amount:number}} opts
 * @returns {{mesh, newFaces, skipped:number}} `skipped` 是被跳过的边数（非流形/边界边）
 */
export function bevelEdges(mesh, edgeKeys, opts = {}) {
  const m = cloneMesh(mesh);
  const amount = Number(opts.amount) || 0;
  const keys = [...new Set(edgeKeys)];
  if (!keys.length || amount <= 0) return { mesh: m, newFaces: [], skipped: 0 };

  const ef = edgeFaceMap(m);
  const vf = vertexFaceMap(m);
  const selEdges = keys.filter(k => (ef.get(k) || []).length === 2);
  const skipped = keys.length - selEdges.length;
  if (!selEdges.length) return { mesh: m, newFaces: [], skipped };
  const selSet = new Set(selEdges);

  // 重建前拓扑的只读视图（positions 用 getter 跟着 m 走：pushVertex 会换掉数组）
  const origFaces = m.faces.map(f => f.slice());
  const om = { get positions() { return m.positions; }, faces: origFaces };

  const touched = new Map();                 // v -> Set(edgeKey)
  for (const k of selEdges) {
    for (const v of parseEdgeKey(k)) {
      if (!touched.has(v)) touched.set(v, new Set());
      touched.get(v).add(k);
    }
  }

  // 顶点 v 处，面 fi 的两条邻边键（沿环的前一条 / 后一条）
  const prevEdgeIn = (fi, v) => {
    const f = om.faces[fi];
    const i = f.indexOf(v);
    return i < 0 ? null : edgeKey(v, f[(i - 1 + f.length) % f.length]);
  };
  const nextEdgeIn = (fi, v) => {
    const f = om.faces[fi];
    const i = f.indexOf(v);
    return i < 0 ? null : edgeKey(v, f[(i + 1) % f.length]);
  };

  // ① 角点列表：`${fi}:${v}` -> [顶点下标...]
  const corners = new Map();
  const listOf = (fi, v) => corners.get(fi + ':' + v) || null;
  for (const [v, vEdges] of touched) {
    const faces = vf.get(v) || [];
    const fan = cyclicFaceFan(om, v, faces);
    const hasSeam = (fi) => selSet.has(prevEdgeIn(fi, v)) || selSet.has(nextEdgeIn(fi, v));
    // 沿 fan 的一个方向找最近的「有选中边」的面，取它在顶点处的角点
    const walkSide = (fi, step) => {
      const idx = fan.indexOf(fi);
      if (idx < 0) return null;
      for (let g = 1; g <= fan.length; g++) {
        // 环绕索引必须对负数取模（早先写成 `+ fan.length * (g + 1)`，step = -1 时位置是错的）
        const fk = fan[((idx + step * g) % fan.length + fan.length) % fan.length];
        if (fk === fi) break;
        if (hasSeam(fk)) {
          const list = listOf(fk, v);
          return list && list.length ? list[0] : null;
        }
      }
      return null;
    };
    const p = vertexAt(om, v);
    // **两遍**：第一遍算「自己就有选中边」的面，第二遍算中间面（它要读前者的角点）。
    for (const fi of faces) {
      const ePrev = prevEdgeIn(fi, v);
      const eNext = nextEdgeIn(fi, v);
      if (ePrev == null || eNext == null) continue;
      const sPrev = selSet.has(ePrev), sNext = selSet.has(eNext);
      if (!sPrev && !sNext) continue;
      const dir = (sPrev && sNext)
        ? faceCornerInsetDir(om, om.faces[fi], v)
        : inPlaneInwardNormal(om, om.faces[fi], sPrev ? ePrev : eNext);
      if (!dir) continue;
      corners.set(fi + ':' + v, [pushVertex(m, add3(p, mul3(dir, amount)))]);
    }
    for (const fi of faces) {
      if (listOf(fi, v)) continue;
      const ePrev = prevEdgeIn(fi, v);
      const eNext = nextEdgeIn(fi, v);
      if (ePrev == null || eNext == null) continue;
      if (selSet.has(ePrev) || selSet.has(eNext)) continue;
      const a = walkSide(fi, -1), b = walkSide(fi, +1);
      if (a == null || b == null) continue;
      corners.set(fi + ':' + v, [a, b]);
    }
  }

  const newFaces = [];
  // ② 面环重建：把每个面里的 v 换成它的角点列表（保持顺序）
  m.faces = m.faces.map((f, fi) => {
    const out = [];
    for (const v of f) {
      const list = listOf(fi, v);
      if (list) out.push(...list);
      else out.push(v);
    }
    return out;
  });

  // ③ 斜面
  for (const k of selEdges) {
    const [a, b] = parseEdgeKey(k);
    const [f1, f2] = ef.get(k);
    const l1a = listOf(f1, a), l1b = listOf(f1, b), l2a = listOf(f2, a), l2b = listOf(f2, b);
    if (!l1a || !l1b || !l2a || !l2b) continue;
    const quad = dedupeRing([l1a[0], l1b[0], l2b[0], l2a[0]]);
    if (quad.length < 3) continue;
    newFaces.push(m.faces.length);
    m.faces.push(orientFace(om, quad, avgNormal(om, [f1, f2])));
  }

  // ④ 缝合三角形：非选中边 (v,q) 两侧「贴着这条边」的角点不同就补一个三角形。
  //    每条非选中边只处理一次（按边去重）；两侧角点相同说明它们本来就共用那条边。
  const adjacentCorner = (fi, v, e) => {
    const list = listOf(fi, v);
    if (!list || !list.length) return null;
    if (list.length === 1) return list[0];
    if (prevEdgeIn(fi, v) === e) return list[0];
    if (nextEdgeIn(fi, v) === e) return list[1];
    return null;
  };
  for (const [v] of touched) {
    const faces = vf.get(v) || [];
    const done = new Set();
    for (const fi of faces) {
      for (const e of [prevEdgeIn(fi, v), nextEdgeIn(fi, v)]) {
        if (e == null || selSet.has(e) || done.has(e)) continue;
        done.add(e);
        const z = parseEdgeKey(e).find(x => x !== v);
        const pair = ef.get(e) || [];
        if (pair.length !== 2) continue;
        const [fA, fB] = pair;
        const c1 = adjacentCorner(fA, v, e);
        const c2 = adjacentCorner(fB, v, e);
        if (c1 == null || c2 == null || c1 === c2) continue;
        const tri = dedupeRing([c1, z, c2]);
        if (tri.length < 3) continue;
        newFaces.push(m.faces.length);
        m.faces.push(orientFace(om, tri, avgNormal(om, [fA, fB])));
      }
    }
  }

  // ⑤ 盖面：顶点的所有相邻面都至少有一条选中边时才需要
  for (const [v] of touched) {
    const faces = vf.get(v) || [];
    if (!faces.length) continue;
    const allSeam = faces.every(fi => selSet.has(prevEdgeIn(fi, v)) || selSet.has(nextEdgeIn(fi, v)));
    if (!allSeam) continue;
    const fan = cyclicFaceFan(om, v, faces);
    const loop = dedupeRing(fan.flatMap(fi => listOf(fi, v) || []));
    if (loop.length < 3) continue;
    const oriented = orientFace(om, loop, avgNormal(om, fan));
    if (oriented.length < 3) continue;
    newFaces.push(m.faces.length);
    m.faces.push(oriented);
  }

  // 收尾焊接：边环/顶点处的两个角点可能落在**同一个位置**（一个角上两条选中边各自的偏移
  // 点在侧面重合），不焊接就会留下重合顶点——采样出来会重复、边表也会多算。
  // Blender 的倒角内部也做这一步（merge by distance）。
  return { mesh: weldByDistance(compactMesh(m), WELD_EPS).mesh, newFaces, skipped };
}
/**
 * 顶点周围面的**环形**顺序：`fan[i+1]` 是 `fan[i]` 跨过它「后一条邻边」的那个面。
 * 与 `orderFaceFan` 的区别：那个只保证「连成一圈」，这里保证**方向一致**——
 * 倒角要按「前一条/后一条边」分情况，方向错了整块会拧。
 */
function cyclicFaceFan(m, v, faces) {
  if (faces.length === 0) return [];
  if (faces.length === 1) return [faces[0]];
  const ef = edgeFaceMap(m);
  const nextFace = (fi) => {
    const f = m.faces[fi];
    const i = faceIndexOfVertex(f, v);
    if (i < 0) return null;
    const nb = f[(i + 1) % f.length];
    const list = ef.get(edgeKey(v, nb)) || [];
    const other = list.find(x => x !== fi);
    return other === undefined ? null : other;
  };
  const out = [faces[0]];
  const seen = new Set(out);
  for (let guard = 0; guard < faces.length; guard++) {
    const nf = nextFace(out[out.length - 1]);
    if (nf == null || seen.has(nf)) break;
    out.push(nf);
    seen.add(nf);
  }
  return out.length === faces.length ? out : orderFaceFan(m, v, faces);
}

/** 边的**面内**法线（在面 f 里、垂直于该边、指向面内部） */
function inPlaneInwardNormal(m, f, k) {
  const [a, b] = parseEdgeKey(k);
  const pa = vertexAt(m, a), pb = vertexAt(m, b);
  const dir = norm3(sub3(pb, pa));
  const fn = faceNormal(m, f);
  let nrm = cross3(fn, dir);
  const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
  if (len < 1e-9) return null;
  nrm = mul3(nrm, 1 / len);
  // 指向面内部：与「边中点 → 面心」同向
  const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
  const c = faceCenter(m, f);
  if (dot3(nrm, sub3(c, mid)) < 0) nrm = mul3(nrm, -1);
  return nrm;
}

/** 若干面的平均法线（用来判断新面该用哪个绕序） */
function avgNormal(m, faceIdxList) {
  const acc = [0, 0, 0];
  for (const fi of faceIdxList) {
    const f = m.faces[fi];
    if (!f) continue;
    const n = faceNormal(m, f);
    acc[0] += n[0]; acc[1] += n[1]; acc[2] += n[2];
  }
  return norm3(acc);
}

/** 让面的绕序使得法线朝向 `want`；反向会改变几何朝向，所以必须显式校正 */
function orientFace(m, ring, want) {
  if (!want || (!want[0] && !want[1] && !want[2])) return ring;
  const n = faceNormal(m, ring);
  if (dot3(n, want) >= 0) return ring;
  return ring.slice().reverse();
}

/**
 * 把顶点 v 周围的面按**环形顺序**排好（沿共享边从一个面走到下一个面）。
 * 倒角的顶点盖依赖这个顺序：顺序错了盖面会自交。
 * 开放面片或非流形（走不成一圈）时退回输入顺序。
 */
function orderFaceFan(m, v, faces) {
  if (faces.length <= 2) return faces.slice();
  const ef = edgeFaceMap(m);
  const nextFace = (fi) => {
    const f = m.faces[fi];
    const i = faceIndexOfVertex(f, v);
    if (i < 0) return null;
    const n = f.length;
    for (const nb of [f[(i - 1 + n) % n], f[(i + 1) % n]]) {
      const list = ef.get(edgeKey(v, nb)) || [];
      const other = list.find(x => x !== fi);
      if (other !== undefined && faces.includes(other)) return other;
    }
    return null;
  };
  const out = [faces[0]];
  const seen = new Set(out);
  for (let guard = 0; guard < faces.length + 1; guard++) {
    const nf = nextFace(out[out.length - 1]);
    if (nf == null || seen.has(nf)) break;
    out.push(nf);
    seen.add(nf);
  }
  return out.length === faces.length ? out : faces.slice();
}

/** 盖面里去掉连续重复项（角点与未受影响的顶点重合时会重复） */
function dedupeRing(loop) {
  const out = [];
  for (const x of loop) {
    if (x === undefined) continue;
    if (out.length && out[out.length - 1] === x) continue;
    out.push(x);
  }
  while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
  return out;
}

/** 丢掉没有被任何面引用的顶点，并把面表重编号 */
export function compactMesh(m) {
  const used = new Set();
  for (const f of m.faces) for (const v of f) used.add(v);
  if (used.size === vertexCount(m)) return { positions: new Float64Array(m.positions), faces: m.faces.map(f => f.slice()) };
  const order = [...used].sort((a, b) => a - b);
  const remap = new Map();
  order.forEach((old, i) => remap.set(old, i));
  const positions = new Float64Array(order.length * 3);
  order.forEach((old, i) => {
    positions[i * 3] = m.positions[old * 3];
    positions[i * 3 + 1] = m.positions[old * 3 + 1];
    positions[i * 3 + 2] = m.positions[old * 3 + 2];
  });
  return { positions, faces: m.faces.map(f => f.map(v => remap.get(v))) };
}

/**
 * 环切：沿**四边形环**走一圈，在每个面上插一条新边。
 *
 * 走法：从起始边出发，遇到它的每个四边面就把它切开（切该边 + 对面的边），
 * 然后从「对面的边」继续往外走——这正是四边形环的定义。
 * 碰到非四边面或网格边界就停（Blender 的环切「切不过去」也是这个行为）。
 *
 * @param {string} startEdgeKey
 * @param {number} t 位置（0..1，沿边参数）
 * @returns {{mesh, newEdges:string[], newVerts:number[]}}
 */
export function loopCut(mesh, startEdgeKey, t = 0.5) {
  const m = cloneMesh(mesh);
  const ef = edgeFaceMap(m);
  const splitOf = new Map();
  const newVerts = [];
  const newEdges = [];
  const doneFaces = new Set();
  const cutEdges = new Set();

  const splitEdge = (k) => {
    if (splitOf.has(k)) return splitOf.get(k);
    const [a, b] = parseEdgeKey(k);
    const pa = vertexAt(m, a), pb = vertexAt(m, b);
    const nv = pushVertex(m, [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t]);
    splitOf.set(k, nv);
    newVerts.push(nv);
    return nv;
  };

  const queue = [startEdgeKey];
  while (queue.length) {
    const k = queue.shift();
    if (cutEdges.has(k)) continue;
    cutEdges.add(k);
    const nv = splitEdge(k);
    for (const fi of (ef.get(k) || [])) {
      if (doneFaces.has(fi)) continue;
      const f = m.faces[fi];
      if (f.length !== 4) continue;             // 只切四边面
      const i = edgeIndexInFace(f, k);
      if (i < 0) continue;
      const a = f[i], b = f[(i + 1) % 4], c = f[(i + 2) % 4], d = f[(i + 3) % 4];
      const oppKey = edgeKey(c, d);
      const ov = splitEdge(oppKey);
      m.faces[fi] = [a, nv, ov, d];
      m.faces.push([nv, b, c, ov]);
      newEdges.push(edgeKey(nv, ov));
      doneFaces.add(fi);
      queue.push(oppKey);                        // 沿环保继续
    }
  }
  return { mesh: compactMesh(m), newEdges, newVerts };
}

function edgeIndexInFace(f, k) {
  for (let i = 0; i < f.length; i++) if (edgeKey(f[i], f[(i + 1) % f.length]) === k) return i;
  return -1;
}

/**
 * 用平面切割网格（knife 的「投影切割」内核）：把与平面相交的每个面切成两块。
 * 视口里画线切割时，把那条线与视线方向张成的平面传进来即可。
 *
 * 只处理「一个面上恰好两个交点」这一情形（绝大多数情况）。平面正巧穿过顶点、
 * 或一个面被切出两个以上交点时**跳过该面**（不猜），这样不会产出畸形的拓扑。
 *
 * @param {{origin:number[], normal:number[]}} plane
 * @returns {{mesh, newVerts:number[]}}
 */
export function knifeByPlane(mesh, plane) {
  const m = cloneMesh(mesh);
  const n = norm3(plane.normal);
  if (!n[0] && !n[1] && !n[2]) return { mesh: m, newVerts: [] };
  const d = (p) => dot3(sub3(p, plane.origin), n);
  const newVerts = [];
  const eps = 1e-7;
  const out = [];
  for (const f of m.faces) {
    const ds = f.map(v => d(vertexAt(m, v)));
    const hasPos = ds.some(x => x > eps);
    const hasNeg = ds.some(x => x < -eps);
    if (!hasPos || !hasNeg) { out.push(f); continue; }   // 整个面在一侧
    // 沿环展开：每个顶点后面可能跟一个「边上的交点」
    const ring = [];
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      const da = ds[i], db = ds[(i + 1) % f.length];
      ring.push({ v: a, cut: false });
      if (da * db < 0) {
        const pa = vertexAt(m, a), pb = vertexAt(m, b);
        const s = da / (da - db);
        const nv = pushVertex(m, [pa[0] + (pb[0] - pa[0]) * s, pa[1] + (pb[1] - pa[1]) * s, pa[2] + (pb[2] - pa[2]) * s]);
        newVerts.push(nv);
        ring.push({ v: nv, cut: true });
      }
    }
    const cutIdx = ring.map((r, i) => (r.cut ? i : -1)).filter(i => i >= 0);
    if (cutIdx.length !== 2) { out.push(f); continue; }   // 不猜：跳过
    const [ia, ib] = cutIdx;
    const A = dedupeRing(ring.slice(ia, ib + 1).map(r => r.v));
    const B = dedupeRing([...ring.slice(ib), ...ring.slice(0, ia + 1)].map(r => r.v));
    if (A.length >= 3) out.push(A);
    if (B.length >= 3) out.push(B);
  }
  m.faces = out.filter(f => f.length >= 3);
  // 交点是在**每个面各自**求的，共享边上的同一个交点会被生成两次 → 必须焊接，
  // 否则切完的网格沿切缝裂开（compactMesh 只收孤立点，不做焊接）。
  return { mesh: weldByDistance(compactMesh(m), WELD_EPS).mesh, newVerts };
}

/** 用一串世界点（在网格表面上）连成的折线切割——视口里画线的那个入口 */
export function knifeByPolyline(mesh, points) {
  if (!points || points.length < 2) return { mesh: cloneMesh(mesh), newVerts: [] };
  // 折线切割本质上是一串平面切：每段 + 视线方向构成一个平面（调用方传进来的点已经
  // 投影到网格上了，所以逐段切就等价于沿折线切）
  let cur = cloneMesh(mesh);
  const verts = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const dir = sub3(b, a);
    let normal = cross3(dir, [0, 1, 0]);
    if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-9) normal = cross3(dir, [1, 0, 0]);
    const r = knifeByPlane(cur, { origin: a, normal });
    cur = r.mesh;
    verts.push(...r.newVerts);
  }
  return { mesh: cur, newVerts: verts };
}

/**
 * 细分选中的面：四边面切成 4 个四边面（中点 + 面心），三角形切成 3 个四边面。
 * 只细分选中的面；未选中的面不动（会出现悬挂点，与 Blender 的 Subdivide 一致）。
 */
export function subdivideFaces(mesh, faceIdx) {
  const m = cloneMesh(mesh);
  const sel = [...new Set(faceIdx)].filter(i => i >= 0 && i < m.faces.length);
  if (!sel.length) return { mesh: m, newFaces: [] };
  const edgeMid = new Map();
  const midOf = (a, b) => {
    const k = edgeKey(a, b);
    if (edgeMid.has(k)) return edgeMid.get(k);
    const pa = vertexAt(m, a), pb = vertexAt(m, b);
    const nv = pushVertex(m, [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2]);
    edgeMid.set(k, nv);
    return nv;
  };
  const newFaces = [];
  for (const fi of sel) {
    const f = m.faces[fi];
    const center = pushVertex(m, faceCenter(m, f));
    if (f.length === 3) {
      const mids = [midOf(f[0], f[1]), midOf(f[1], f[2]), midOf(f[2], f[0])];
      // 三角形 → 3 个四边面（每个角一个，扇心是面心）
      for (let i = 0; i < 3; i++) {
        const q = [f[i], mids[i], center, mids[(i - 1 + 3) % 3]];
        if (i === 0) { m.faces[fi] = q; newFaces.push(fi); }
        else { newFaces.push(m.faces.length); m.faces.push(q); }
      }
    } else {
      const mids = f.map((v, i) => midOf(v, f[(i + 1) % f.length]));
      for (let i = 0; i < f.length; i++) {
        const q = [f[i], mids[i], center, mids[(i - 1 + f.length) % f.length]];
        if (i === 0) { m.faces[fi] = q; newFaces.push(fi); }
        else { newFaces.push(m.faces.length); m.faces.push(q); }
      }
    }
  }
  return { mesh: m, newFaces };
}

/** 合并顶点：把 `verts` 合并到一个点（取质心），面表里全部替换；退化面被丢掉 */
export function mergeVertices(mesh, verts) {
  const m = cloneMesh(mesh);
  const list = [...new Set(verts)].filter(v => v >= 0 && v < vertexCount(m));
  if (list.length < 2) return { mesh: m, newVertex: list[0] ?? -1 };
  const c = [0, 0, 0];
  for (const v of list) { const p = vertexAt(m, v); c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  c[0] /= list.length; c[1] /= list.length; c[2] /= list.length;
  const target = list[0];
  m.positions[target * 3] = c[0];
  m.positions[target * 3 + 1] = c[1];
  m.positions[target * 3 + 2] = c[2];
  const kill = new Set(list.slice(1));
  m.faces = m.faces
    .map(f => dedupeRing(f.map(v => (kill.has(v) ? target : v))))
    .filter(f => f.length >= 3);
  return { mesh: compactMesh(m), newVertex: target };
}

/** 删除面（保留顶点；孤立顶点由 compactMesh 收掉） */
export function deleteFaces(mesh, faceIdx) {
  const m = cloneMesh(mesh);
  const kill = new Set(faceIdx);
  m.faces = m.faces.filter((_, i) => !kill.has(i));
  return { mesh: compactMesh(m) };
}

/**
 * 溶解边：把选中的边从网格里抹掉（两侧的面合并成一个）。共面时才能合并且形状合法。
 * 与「删除边」不同：溶解保留面，只是去掉那条边（Blender 的 X → Dissolve Edges）。
 */
export function dissolveEdges(mesh, edgeKeys) {
  let cur = cloneMesh(mesh);
  for (const k of edgeKeys) {
    const ef = edgeFaceMap(cur);
    const list = ef.get(k) || [];
    if (list.length !== 2) continue;
    const [i, j] = list;
    const ring = mergeTwoFaces(cur, cur.faces[i], cur.faces[j]);
    if (!ring) continue;
    cur.faces[i] = ring;
    cur.faces.splice(j, 1);
  }
  return { mesh: compactMesh(cur) };
}

/** 翻转选中的面（法线反向）；不传面下标就翻整个网格 */
export function flipFaces(mesh, faceIdx) {
  const m = cloneMesh(mesh);
  const sel = faceIdx && faceIdx.length ? new Set(faceIdx) : null;
  m.faces = m.faces.map((f, i) => ((!sel || sel.has(i)) ? f.slice().reverse() : f));
  return { mesh: m };
}

/** 按距离焊接（编辑模式里「合并按距离」的实现） */
export function weldByDistance(mesh, eps = 1e-4) {
  const m = cloneMesh(mesh);
  const q = 1 / eps;
  const map = new Map();
  const remap = new Map();
  for (let i = 0; i < vertexCount(m); i++) {
    const p = vertexAt(m, i);
    const key = Math.round(p[0] * q) + ',' + Math.round(p[1] * q) + ',' + Math.round(p[2] * q);
    if (map.has(key)) remap.set(i, map.get(key));
    else map.set(key, i);
  }
  if (!remap.size) return { mesh: m, merged: 0 };
  m.faces = m.faces
    .map(f => dedupeRing(f.map(v => (remap.has(v) ? remap.get(v) : v))))
    .filter(f => f.length >= 3);
  return { mesh: compactMesh(m), merged: remap.size };
}

/** 由三角形汤直接建可编辑网格（编辑模式第一次进入时用） */
export function editableMeshFromGeometry(geometry) { return meshFromGeometry(geometry); }

/** 网格 → 可序列化的紧凑形式（顶点量化成 Int16，面按「长度 + 下标」扁平存） */
export function serializeMesh(m) {
  const n = vertexCount(m);
  if (!n) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = m.positions[i * 3], y = m.positions[i * 3 + 1], z = m.positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const scale = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const Q = 32767;
  const q = new Array(n * 3);
  for (let i = 0; i < n; i++) {
    q[i * 3] = Math.round(((m.positions[i * 3] - minX) / scale) * Q);
    q[i * 3 + 1] = Math.round(((m.positions[i * 3 + 1] - minY) / scale) * Q);
    q[i * 3 + 2] = Math.round(((m.positions[i * 3 + 2] - minZ) / scale) * Q);
  }
  const f = [];
  for (const face of m.faces) { f.push(face.length, ...face); }
  return { v: 1, n, min: [minX, minY, minZ], s: scale, q, f };
}

/** 反序列化：坏数据返回 null（不抛异常，调用方按「没有可编辑网格」处理） */
export function deserializeMesh(data) {
  if (!data || data.v !== 1 || !Array.isArray(data.q) || !Array.isArray(data.f)) return null;
  const n = data.n | 0;
  if (n <= 0 || data.q.length < n * 3) return null;
  const [minX, minY, minZ] = data.min || [0, 0, 0];
  const scale = Number(data.s) || 1;
  const Q = 32767;
  const positions = new Float64Array(n * 3);
  for (let i = 0; i < n * 3; i++) positions[i] = (data.q[i] / Q) * scale + [minX, minY, minZ][i % 3];
  const faces = [];
  let i = 0;
  while (i < data.f.length) {
    const len = data.f[i] | 0;
    if (len < 3 || i + len >= data.f.length + 1) return null;
    const ring = data.f.slice(i + 1, i + 1 + len).map(v => v | 0);
    if (ring.some(v => v < 0 || v >= n)) return null;
    if (new Set(ring).size !== ring.length) return null;
    faces.push(ring);
    i += len + 1;
  }
  if (!faces.length) return null;
  return { positions, faces };
}

// —— 与物体字段 `obj.editMesh` 的对接（object-eval 用；这一层仍然只依赖本文件） ——

/** 量化数据 → 三角形几何结果的缓存。键是**那次写入的那个对象**（见 meshRevision 的说明）。 */
const _emGeom = new WeakMap();

/**
 * `obj.editMesh`（量化形式）→ 采样/导出链路认识的 `{positions, indices, ...}`。
 * 坏数据返回 null（调用方当作「没有可编辑网格」，退回图元参数那条路）。
 * 同一个数据对象只转换一次（求值缓存之外再加一层，避免面板每帧重建时反复反量化）。
 */
export function editableGeometryOf(data) {
  if (!data) return null;
  if (_emGeom.has(data)) return _emGeom.get(data);
  const m = deserializeMesh(data);
  const geo = m ? meshToTriangles(m) : null;
  _emGeom.set(data, geo);
  return geo;
}

/** 同一份数据 → 同一份网格对象（供选择域用；与 editableGeometryOf 同源） */
export function editableMeshOf(data) {
  if (!data) return null;
  const m = deserializeMesh(data);
  return m;
}

/**
 * 网格数据的**修订号**：同一份数据 → 同一个号，新的数据对象 → 新的号。
 *
 * 为什么需要它：求值缓存键（`paramFingerprint`）必须能看出「顶点改了」，
 * 而把整份顶点表拼进字符串会让键变成几百 KB（每个物体一次）。
 *
 * ⚠️ **前提：写入必须是新对象**，不能就地改同一份数据。`cmdSetObjectField` 走
 * `cloneVal` 写的是新对象、`serializeObjects` 也深拷贝，所以这条成立；
 * 自己写代码时也要遵守（就地改会让修订号不变 → 预览停在旧几何上）。
 * 顶点数/面数也进指纹（作为一道便宜的保险）。
 */
const _emRev = new WeakMap();
let _emRevSeq = 0;
export function meshRevision(data) {
  if (!data) return 0;
  let r = _emRev.get(data);
  if (r === undefined) { r = ++_emRevSeq; _emRev.set(data, r); }
  return r;
}