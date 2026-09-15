// 网格资产：把外部模型（`.obj` / `.glb`）读成几何、量化后存进工程，供物体当形状用。
// 设计依据 docs/editor-v18-design.md §4.4。
//
// ## 为什么要有它
//
// 只靠内置图元表达不了真实资产：`15-icosahedron` 这个示例就是手工算出的正二十面体**棱线**，
// 参数化排布写不出来——它需要「导入一个网格，然后沿边采样」。同理，用户想让特效贴合自己的
// 模型（武器、怪物、方块）时，图元是不够的。
//
// ## 三条约束
//
// 1. **导出仍然是参数化程序**（D3）：网格的顶点/三角形表是**几何数据**，与点云无关，
//    所以它和内置图元的顶点表同性质——程序体积只与网格精细度有关，与采样点数无关。
//    真正的采样（按面积分点、抖动）依旧由 `hash` 在游戏内现算。
// 2. **量化存储**：`.pdraw` 里存 `Int16` 归一化坐标 + 包围盒，而不是原始浮点。
//    一个 2000 顶点的模型从 ~24KB 文本降到 ~8KB，而且精度对特效来说完全够（~1/32767 边长）。
// 3. **本模块纯数据**：不碰 DOM、不碰 three、不碰文件系统（读文件由 `io.js` 负责），
//    于是解析、量化、采样都能在 Node 下裸测。
//
// ## OBJ 支持的子集（刻意小）
//
// 只认 `v`（顶点）与 `f`（面），面里的 `v/vt/vn` 三斜杠写法只取顶点索引，
// 支持负索引（相对当前顶点数）与多边形面（按扇形三角化）。
// 顶点法线/贴图坐标/材质不进几何——采样阶段用不到它们（法线由面法线现算）。

/** 解析结果里的几何：与 `buildPrimitiveGeometry` 的产物同形 */
function geometry(positions, indices) {
  return {
    positions: positions instanceof Float32Array ? positions : new Float32Array(positions),
    indices: indices instanceof Uint32Array ? indices : new Uint32Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

/**
 * 解析 `.obj` 文本。
 *
 * @param {string} text
 * @returns {{ok:boolean, geo?:object, reason?:string, stats?:object}}
 */
export function parseObj(text) {
  const src = String(text || '');
  if (!src.trim()) return { ok: false, reason: '空文件' };
  const verts = [];
  const tris = [];
  let lineNo = 0;
  for (const rawLine of src.split(/\r?\n/)) {
    lineNo++;
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    const tag = line.slice(0, sp);
    if (tag === 'v') {
      const parts = line.slice(sp + 1).trim().split(/\s+/);
      const x = Number(parts[0]), y = Number(parts[1]), z = Number(parts[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return { ok: false, reason: `第 ${lineNo} 行的顶点坐标不是数字` };
      }
      verts.push(x, y, z);
    } else if (tag === 'f') {
      const parts = line.slice(sp + 1).trim().split(/\s+/);
      if (parts.length < 3) continue;
      const idx = [];
      for (const p of parts) {
        // `v`、`v/vt`、`v//vn`、`v/vt/vn` 都只取第一段
        const first = p.split('/')[0];
        let n = parseInt(first, 10);
        if (!Number.isFinite(n) || n === 0) return { ok: false, reason: `第 ${lineNo} 行的面索引非法: ${p}` };
        // OBJ 允许负索引：-1 表示「当前最后一个顶点」
        if (n < 0) n = verts.length / 3 + n + 1;
        if (n < 1 || n > verts.length / 3) {
          return { ok: false, reason: `第 ${lineNo} 行的面索引越界: ${p}` };
        }
        idx.push(n - 1);
      }
      // 多边形面按扇形三角化（v0-vi-vi+1）；共线/退化三角形照留，
      // 它们的面积是 0，采样时自然分不到点，不值得在这里特判。
      for (let i = 1; i + 1 < idx.length; i++) tris.push(idx[0], idx[i], idx[i + 1]);
    }
  }
  if (verts.length < 9) return { ok: false, reason: '顶点太少（至少 3 个）' };
  if (tris.length < 3) return { ok: false, reason: '没有可用三角面（只支持 v + f）' };
  const geo = geometry(verts, tris);
  return { ok: true, geo, stats: meshStats(geo) };
}

/**
 * 只有顶点、没有面的网格（`.obj` 里可能只有 `v`，例如点集扫描件）。
 * 这种情况按「每三个顶点一个退化三角形」补不出面，所以单独走**顶点采样**——
 * 调用方据此把采样方式切到 `vertex`。
 */
export function parseObjVertexOnly(text) {
  const src = String(text || '');
  const verts = [];
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('v ')) continue;
    const parts = line.slice(1).trim().split(/\s+/);
    const x = Number(parts[0]), y = Number(parts[1]), z = Number(parts[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    verts.push(x, y, z);
  }
  // 注意 verts 是**扁平**数组：3 个顶点 = 9 个数（早先拿扁平长度跟 3 比，
  // 于是「只有一个顶点」也被当成了合法网格）
  if (verts.length < 9) return null;
  return geometry(verts, []);
}

export function meshStats(geo) {
  if (!geo) return { vertices: 0, triangles: 0, bounds: null };
  const { positions } = geo;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      const v = positions[i + c];
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
  }
  return {
    vertices: Math.floor(positions.length / 3),
    triangles: Math.floor((geo.indices ? geo.indices.length : 0) / 3),
    bounds: positions.length ? { min, max } : null,
  };
}

// —— 量化：Int16 归一化坐标 + 包围盒 ——
// 每个分量用整型存，精度是「包围盒最长边的 1/32767」——对特效来说远超需要，
// 而体积比浮点文本小得多（且定点存储让同一个模型在不同平台上逐位一致）。

export const MESH_QUANT_MAX = 32767;

/**
 * 几何 → 可序列化的紧凑形式。
 * @returns {{q:number[][], min:number[], scale:number, count:number, idx:number[]}}
 *   `q` 是每个顶点的三个整数，`scale` = 最长边 / MESH_QUANT_MAX，还原时 `min + q * scale`
 */
export function quantizeMesh(geo) {
  const st = meshStats(geo);
  if (!st.bounds || !st.vertices) return { count: 0, min: [0, 0, 0], scale: 0, q: [], idx: [] };
  const span = Math.max(
    st.bounds.max[0] - st.bounds.min[0],
    st.bounds.max[1] - st.bounds.min[1],
    st.bounds.max[2] - st.bounds.min[2],
    1e-9,
  );
  const scale = span / MESH_QUANT_MAX;
  const q = [];
  for (let i = 0; i < st.vertices; i++) {
    q.push(
      Math.round((geo.positions[i * 3] - st.bounds.min[0]) / scale),
      Math.round((geo.positions[i * 3 + 1] - st.bounds.min[1]) / scale),
      Math.round((geo.positions[i * 3 + 2] - st.bounds.min[2]) / scale),
    );
  }
  return {
    count: st.vertices,
    min: st.bounds.min.map(v => Number(v.toPrecision(8))),
    scale: Number(scale.toPrecision(8)),
    q,
    idx: geo.indices ? Array.from(geo.indices) : [],
  };
}

/** 紧凑形式 → 几何（与 `quantizeMesh` 严格互逆到量化精度） */
export function dequantizeMesh(raw) {
  if (!raw || !Array.isArray(raw.q) || !raw.count) return null;
  const min = Array.isArray(raw.min) ? raw.min.map(Number) : [0, 0, 0];
  const scale = Number(raw.scale) || 0;
  const positions = new Float32Array(raw.count * 3);
  for (let i = 0; i < raw.count; i++) {
    positions[i * 3] = min[0] + (Number(raw.q[i * 3]) || 0) * scale;
    positions[i * 3 + 1] = min[1] + (Number(raw.q[i * 3 + 1]) || 0) * scale;
    positions[i * 3 + 2] = min[2] + (Number(raw.q[i * 3 + 2]) || 0) * scale;
  }
  const idx = Array.isArray(raw.idx) ? raw.idx.map(v => Math.max(0, Math.trunc(Number(v) || 0))) : [];
  // 索引越界的三角形整条丢掉（宁可少几个面，也不要让采样读到不存在的顶点）
  const safe = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    if (idx[t] < raw.count && idx[t + 1] < raw.count && idx[t + 2] < raw.count) {
      safe.push(idx[t], idx[t + 1], idx[t + 2]);
    }
  }
  return geometry(positions, safe);
}

/** 网格资产对象（存在 `state.meshAssets` 里，序列化进 `.pdraw`） */
export function makeMeshAsset(name, geo, opts = {}) {
  const st = meshStats(geo);
  return {
    id: opts.id || ('m' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36)),
    name: String(name || 'mesh').slice(0, 64),
    source: opts.source || 'obj',
    vertices: st.vertices,
    triangles: st.triangles,
    data: quantizeMesh(geo),
    geo,
  };
}

/** 从资产取几何（内存里没有就从量化数据还原，并缓存回来） */
export function assetGeometry(asset) {
  if (!asset) return null;
  if (asset.geo) return asset.geo;
  const g = dequantizeMesh(asset.data);
  if (g) asset.geo = g;
  return g;
}

export function assetSummary(asset) {
  if (!asset) return '';
  return `${asset.vertices} 顶点 · ${asset.triangles} 三角面`;
}

// —— 边采样：沿网格的**棱**布点 ——
//
// 这是「正二十面体棱线」那类网格特效需要的：点在边上，不在面上。
// 与 surface 采样的区别只有「往哪儿放点」，所以这里只算「边表 + 每条边的长度」，
// 具体分点由调用方（sampling.js）按密度与 hash 现算——与 surface 同一套做法，
// 于是生成程序里也能用同样的公式现算（见 sample-program 的表结构）。

/**
 * 去重后的边表（无向边按小序号在前去重）。
 * @returns {{a:number[], b:number[], total:number, cum:number[]}}
 */
export function edgeTable(geo) {
  if (!geo || !geo.indices || !geo.indices.length) return { a: [], b: [], total: 0, cum: [0] };
  const seen = new Set();
  const a = [];
  const b = [];
  const lens = [];
  let total = 0;
  const push = (i, j) => {
    const lo = Math.min(i, j), hi = Math.max(i, j);
    if (lo === hi) return;
    const key = lo * 4294967296 + hi;   // 顶点数在 2^16 以内时足够；更大也不会撞（double 有 53 位）
    if (seen.has(key)) return;
    seen.add(key);
    a.push(lo);
    b.push(hi);
    const len = Math.hypot(
      geo.positions[hi * 3] - geo.positions[lo * 3],
      geo.positions[hi * 3 + 1] - geo.positions[lo * 3 + 1],
      geo.positions[hi * 3 + 2] - geo.positions[lo * 3 + 2],
    );
    lens.push(len);
    total += len;
  };
  for (let t = 0; t + 2 < geo.indices.length; t += 3) {
    const i = geo.indices[t], j = geo.indices[t + 1], k = geo.indices[t + 2];
    push(i, j); push(j, k); push(k, i);
  }
  const cum = [0];
  for (const len of lens) cum.push(cum[cum.length - 1] + len);
  return { a, b, total, cum };
}

/** 边采样的点数预估：总边长 × 密度（与 surface 的「面积 × 密度²」同一个量纲） */
export function estimateEdgeCount(geo, density) {
  const d = Math.max(0.0001, Number(density) || 8);
  const t = edgeTable(geo);
  if (!t.total) return 0;
  return Math.max(1, Math.round(t.total * d));
}
