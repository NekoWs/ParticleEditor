// 内置图元：几何源。
//
// 每个图元产出「三角形带索引的顶点位置」，面积与顶点分布都要正确且**确定性**。
// 这里只做几何，不做点云——变成粒子是 sampling.js 的事，两者的参数互相独立
// （低模笼子 + 独立采样密度，见 docs/editor-v18-design.md D17）。
//
// 坐标约定：Y-up，+Z 为「前」（与 Minecraft 一致，见设计文档 §7）。
// 所有图元以原点为中心，单位是「格」。

import { mulberry32 } from '../script/fastmath.js';

export const PRIMITIVES = ['box', 'plane', 'uvSphere', 'icoSphere', 'cylinder', 'cone', 'torus', 'curve'];

// 工具栏「+」按钮的快速清单（§13.1.3）：只列最常用的五种几何体。
// 完整清单（含平面/环体/曲线 + 文本/点云/摄像机）在 Shift+A 的「添加」菜单里。
// 放这里而不是 UI 里，是为了让它可被单测（UI 模块顶层会碰 DOM，node 下 import 不了）。
export const QUICK_PRIMITIVES = ['box', 'cone', 'cylinder', 'uvSphere', 'icoSphere'];

// 参数定义：与 object-registry 的 defaultParams 对接。
// 每个字段 { def, min, max, step, int } —— 面板按它生成控件，校验按它钳制。
export const PRIMITIVE_PARAMS = {
  box: {
    width: { def: 1, min: 0.001, max: 64, step: 0.1 },
    height: { def: 1, min: 0.001, max: 64, step: 0.1 },
    depth: { def: 1, min: 0.001, max: 64, step: 0.1 },
    segX: { def: 1, min: 1, max: 64, step: 1, int: true },
    segY: { def: 1, min: 1, max: 64, step: 1, int: true },
    segZ: { def: 1, min: 1, max: 64, step: 1, int: true },
  },
  plane: {
    width: { def: 1, min: 0.001, max: 256, step: 0.1 },
    height: { def: 1, min: 0.001, max: 256, step: 0.1 },
    segX: { def: 1, min: 1, max: 256, step: 1, int: true },
    segY: { def: 1, min: 1, max: 256, step: 1, int: true },
  },
  uvSphere: {
    radius: { def: 0.5, min: 0.001, max: 64, step: 0.05 },
    segU: { def: 24, min: 3, max: 256, step: 1, int: true },
    segV: { def: 12, min: 2, max: 256, step: 1, int: true },
  },
  icoSphere: {
    radius: { def: 0.5, min: 0.001, max: 64, step: 0.05 },
    subdiv: { def: 1, min: 0, max: 5, step: 1, int: true },
  },
  cylinder: {
    radius: { def: 0.5, min: 0.001, max: 64, step: 0.05 },
    height: { def: 1, min: 0.001, max: 64, step: 0.1 },
    segU: { def: 24, min: 3, max: 256, step: 1, int: true },
    segV: { def: 1, min: 1, max: 128, step: 1, int: true },
    caps: { def: true },
  },
  cone: {
    radius: { def: 0.5, min: 0.001, max: 64, step: 0.05 },
    height: { def: 1, min: 0.001, max: 64, step: 0.1 },
    segU: { def: 24, min: 3, max: 256, step: 1, int: true },
    segV: { def: 1, min: 1, max: 128, step: 1, int: true },
    caps: { def: true },
  },
  torus: {
    radius: { def: 0.5, min: 0.001, max: 64, step: 0.05 },
    tube: { def: 0.15, min: 0.001, max: 32, step: 0.01 },
    segU: { def: 32, min: 3, max: 512, step: 1, int: true },
    segV: { def: 12, min: 3, max: 256, step: 1, int: true },
  },
  curve: {
    // 控制点存在 params.points（面板用列表编辑），跨度用于 Catmull-Rom 细分
    subdiv: { def: 8, min: 1, max: 256, step: 1, int: true },
    closed: { def: false },
    radius: { def: 0, min: 0, max: 16, step: 0.01 },
  },
};

const DEFAULT_CURVE_POINTS = [[-1, 0, 0], [0, 1, 0], [1, 0, 0]];

export function defaultParamsFor(primitive) {
  const defs = PRIMITIVE_PARAMS[primitive];
  if (!defs) throw new Error(`未知图元: ${primitive}`);
  const out = {};
  for (const [k, d] of Object.entries(defs)) out[k] = d.def;
  if (primitive === 'curve') out.points = DEFAULT_CURVE_POINTS.map(p => p.slice());
  return out;
}

// 把面板/文件里来的值钳到合法区间并取整。
export function coerceParams(primitive, raw) {
  const defs = PRIMITIVE_PARAMS[primitive];
  if (!defs) throw new Error(`未知图元: ${primitive}`);
  const out = defaultParamsFor(primitive);
  for (const [k, d] of Object.entries(defs)) {
    if (raw == null || raw[k] === undefined) continue;
    if (typeof d.def === 'boolean') { out[k] = !!raw[k]; continue; }
    let v = Number(raw[k]);
    if (!Number.isFinite(v)) continue;
    if (d.int) v = Math.round(v);
    if (d.min != null) v = Math.max(d.min, v);
    if (d.max != null) v = Math.min(d.max, v);
    out[k] = v;
  }
  if (primitive === 'curve' && Array.isArray(raw && raw.points)) {
    out.points = raw.points
      .filter(p => Array.isArray(p) && p.length >= 3)
      .map(p => [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0]);
    if (out.points.length < 2) out.points = DEFAULT_CURVE_POINTS.map(p => p.slice());
  }
  return out;
}

// 几何结果：{ positions: Float32Array(x,y,z...), indices: Uint32Array, vertexCount, triangleCount }
function geometry(positions, indices) {
  return {
    positions: positions instanceof Float32Array ? positions : new Float32Array(positions),
    indices: indices instanceof Uint32Array ? indices : new Uint32Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

/**
 * 把物体的**旋转与缩放**烘进顶点表（平移不动——平移由函数对象的 `center` 承担）。
 *
 * 为什么需要它：视口预览会套物体的 transform，而导出只把 `transform.pos` 写成 `center`，
 * 旋转/缩放从来没进过生成程序。于是「转过 90° 的物体在编辑器里是躺着的、在游戏里是立着的」——
 * 预览与游戏内分岔，正是这份文档一直在消灭的那类问题。
 *
 * 口径与预览侧（`object-preview.localToWorld`）**必须一致**：
 * 先按分量缩放，再按 extrinsic XYZ 旋转（先 X、再 Y、再 Z，等价 THREE 的 `Euler('ZYX')`），
 * 最后才是平移。这里只做前两步，调用方自己加平移。
 *
 * @param {{positions:Float32Array, indices:Uint32Array, vertexCount:number, triangleCount:number}} geo
 * @param {{rot:number[], scl:number[]}} transform rot 是**角度**（与物体字段同单位）
 * @returns {object} 新的几何（不改入参）
 */
export function applyObjectTransform(geo, transform) {
  if (!geo || !transform) return geo;
  const rot = Array.isArray(transform.rot) ? transform.rot : [0, 0, 0];
  const scl = Array.isArray(transform.scl) ? transform.scl : [1, 1, 1];
  const identity = rot.every(v => !v) && scl.every(v => v === 1);
  if (identity) return geo;
  const d = Math.PI / 180;
  const rx = rot[0] * d, ry = rot[1] * d, rz = rot[2] * d;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz·Ry·Rx（extrinsic XYZ）
  const m00 = cz * cy;
  const m01 = cz * sy * sx - sz * cx;
  const m02 = cz * sy * cx + sz * sx;
  const m10 = sz * cy;
  const m11 = sz * sy * sx + cz * cx;
  const m12 = sz * sy * cx - cz * sx;
  const m20 = -sy;
  const m21 = cy * sx;
  const m22 = cy * cx;
  const src = geo.positions;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i] * scl[0], y = src[i + 1] * scl[1], z = src[i + 2] * scl[2];
    out[i] = m00 * x + m01 * y + m02 * z;
    out[i + 1] = m10 * x + m11 * y + m12 * z;
    out[i + 2] = m20 * x + m21 * y + m22 * z;
  }
  return {
    positions: out,
    indices: geo.indices,
    vertexCount: geo.vertexCount,
    triangleCount: geo.triangleCount,
  };
}

/**
 * 生成图元几何。
 * @param {string} primitive PRIMITIVES 之一
 * @param {object} rawParams 会被 coerceParams 规整
 * @returns {{positions:Float32Array, indices:Uint32Array, vertexCount:number, triangleCount:number}}
 */
export function buildPrimitiveGeometry(primitive, rawParams) {
  const p = coerceParams(primitive, rawParams);
  switch (primitive) {
    case 'box': return box(p);
    case 'plane': return plane(p);
    case 'uvSphere': return uvSphere(p);
    case 'icoSphere': return icoSphere(p);
    case 'cylinder': return cylinder(p);
    case 'cone': return cone(p);
    case 'torus': return torus(p);
    case 'curve': return curve(p);
    default: throw new Error(`未知图元: ${primitive}`);
  }
}

// 每个面单独一份顶点（不做顶点合并）：法线朝外、UV 采样与面积加权都靠它。
// 顶点加倍换来的是「面片独立」这个简化，采样阶段不必处理共享顶点。
function grid(width, height, segX, segY, map) {
  const pos = [];
  const idx = [];
  const nx = Math.max(1, segX | 0);
  const ny = Math.max(1, segY | 0);
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const [x, y, z] = map(i / nx, j / ny);
      pos.push(x, y, z);
    }
  }
  const row = nx + 1;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * row + i;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  return geometry(pos, idx);
}

function box(p) {
  const hx = p.width / 2, hy = p.height / 2, hz = p.depth / 2;
  const pos = [];
  const idx = [];
  const push = (x, y, z) => { pos.push(x, y, z); return pos.length / 3 - 1; };
  // 六个面各自成网格；每面顶点独立，避免跨面共享导致法线/采样混乱
  const addFace = (map, segU, segV) => {
    const base = pos.length / 3;
    for (let j = 0; j <= segV; j++) {
      for (let i = 0; i <= segU; i++) {
        const [x, y, z] = map(i / segU, j / segV);
        push(x, y, z);
      }
    }
    const row = segU + 1;
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = base + j * row + i;
        idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
      }
    }
  };
  const { segX, segY, segZ } = p;
  addFace((u, v) => [-hx + u * p.width, -hy + v * p.height, hz], segX, segY);            // +Z
  addFace((u, v) => [hx - u * p.width, -hy + v * p.height, -hz], segX, segY);            // -Z
  addFace((u, v) => [-hx, -hy + v * p.height, -hz + u * p.depth], segZ, segY);           // -X
  addFace((u, v) => [hx, -hy + v * p.height, hz - u * p.depth], segZ, segY);             // +X
  addFace((u, v) => [-hx + u * p.width, hy, hz - v * p.depth], segX, segZ);              // +Y
  addFace((u, v) => [-hx + u * p.width, -hy, -hz + v * p.depth], segX, segZ);            // -Y
  return geometry(pos, idx);
}

function plane(p) {
  const hx = p.width / 2, hz = p.height / 2;
  return grid(p.width, p.height, p.segX, p.segY,
    (u, v) => [-hx + u * p.width, 0, hz - v * p.height]);
}

// UV 球：极点处三角形退化成一点（面积加权采样时会被自动低权重，不影响正确性）
function uvSphere(p) {
  const { radius, segU, segV } = p;
  const pos = [];
  const idx = [];
  for (let j = 0; j <= segV; j++) {
    const phi = (j / segV) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let i = 0; i <= segU; i++) {
      const theta = (i / segU) * Math.PI * 2;
      pos.push(radius * sp * Math.sin(theta), radius * cp, radius * sp * Math.cos(theta));
    }
  }
  const row = segU + 1;
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * row + i;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  return geometry(pos, idx);
}

// 正二十面体细分：subdiv 次每条边二分。顶点做归一化，三角形保持等边倾向。
function icoSphere(p) {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(normalize);
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < (p.subdiv | 0); s++) {
    const mid = new Map();
    const next = [];
    const midOf = (a, b) => {
      const key = a < b ? a + ':' + b : b + ':' + a;
      const hit = mid.get(key);
      if (hit != null) return hit;
      const v = normalize([
        (verts[a][0] + verts[b][0]) / 2,
        (verts[a][1] + verts[b][1]) / 2,
        (verts[a][2] + verts[b][2]) / 2,
      ]);
      const i = verts.push(v) - 1;
      mid.set(key, i);
      return i;
    };
    for (const [a, b, c] of faces) {
      const ab = midOf(a, b), bc = midOf(b, c), ca = midOf(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const pos = [];
  for (const v of verts) pos.push(v[0] * p.radius, v[1] * p.radius, v[2] * p.radius);
  const idx = [];
  for (const f of faces) idx.push(f[0], f[1], f[2]);
  return geometry(pos, idx);
}

function normalize(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cylinder(p) {
  const hz = p.height / 2;
  const pos = [];
  const idx = [];
  // 侧面
  const base = pos.length / 3;
  for (let j = 0; j <= p.segV; j++) {
    const y = -hz + (j / p.segV) * p.height;
    for (let i = 0; i <= p.segU; i++) {
      const a = (i / p.segU) * Math.PI * 2;
      pos.push(p.radius * Math.sin(a), y, p.radius * Math.cos(a));
    }
  }
  const row = p.segU + 1;
  for (let j = 0; j < p.segV; j++) {
    for (let i = 0; i < p.segU; i++) {
      const a = base + j * row + i;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  if (p.caps) {
    for (const sign of [1, -1]) {
      const c = pos.length / 3;
      pos.push(0, sign * hz, 0);
      const ring = pos.length / 3;
      for (let i = 0; i <= p.segU; i++) {
        const a = (i / p.segU) * Math.PI * 2;
        pos.push(p.radius * Math.sin(a), sign * hz, p.radius * Math.cos(a));
      }
      for (let i = 0; i < p.segU; i++) {
        if (sign > 0) idx.push(c, ring + i, ring + i + 1);
        else idx.push(c, ring + i + 1, ring + i);
      }
    }
  }
  return geometry(pos, idx);
}

function cone(p) {
  const hz = p.height / 2;
  const pos = [];
  const idx = [];
  const base = pos.length / 3;
  for (let j = 0; j <= p.segV; j++) {
    const f = j / p.segV;
    const y = -hz + f * p.height;
    const r = p.radius * (1 - f);
    for (let i = 0; i <= p.segU; i++) {
      const a = (i / p.segU) * Math.PI * 2;
      pos.push(r * Math.sin(a), y, r * Math.cos(a));
    }
  }
  const row = p.segU + 1;
  for (let j = 0; j < p.segV; j++) {
    for (let i = 0; i < p.segU; i++) {
      const a = base + j * row + i;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  if (p.caps) {
    const c = pos.length / 3;
    pos.push(0, -hz, 0);
    const ring = pos.length / 3;
    for (let i = 0; i <= p.segU; i++) {
      const a = (i / p.segU) * Math.PI * 2;
      pos.push(p.radius * Math.sin(a), -hz, p.radius * Math.cos(a));
    }
    for (let i = 0; i < p.segU; i++) idx.push(c, ring + i + 1, ring + i);
  }
  return geometry(pos, idx);
}

function torus(p) {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= p.segV; j++) {
    const v = (j / p.segV) * Math.PI * 2;
    for (let i = 0; i <= p.segU; i++) {
      const u = (i / p.segU) * Math.PI * 2;
      const cx = (p.radius + p.tube * Math.cos(v)) * Math.sin(u);
      const cy = p.tube * Math.sin(v);
      const cz = (p.radius + p.tube * Math.cos(v)) * Math.cos(u);
      pos.push(cx, cy, cz);
    }
  }
  const row = p.segU + 1;
  for (let j = 0; j < p.segV; j++) {
    for (let i = 0; i < p.segU; i++) {
      const a = j * row + i;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  return geometry(pos, idx);
}

// Catmull-Rom 折线。半径 > 0 时沿曲线扩成管状（用固定参考轴构造圆环，避免扭转）。
function curve(p) {
  const pts = p.points;
  const sub = Math.max(1, p.subdiv | 0);
  const samples = [];
  const closed = !!p.closed;
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  for (let s = 0; s < segCount; s++) {
    const p0 = pts[closed ? (s - 1 + n) % n : Math.max(0, s - 1)];
    const p1 = pts[s % n];
    const p2 = pts[(s + 1) % n];
    const p3 = pts[closed ? (s + 2) % n : Math.min(n - 1, s + 2)];
    for (let k = 0; k < sub; k++) {
      samples.push(catmullRom(p0, p1, p2, p3, k / sub));
    }
  }
  if (!closed) samples.push(pts[n - 1].slice());

  if (p.radius <= 0) {
    // 纯折线：不产三角形，几何只保留顶点（采样走 vertex 或曲线采样）
    const pos = [];
    for (const s of samples) pos.push(s[0], s[1], s[2]);
    return geometry(pos, []);
  }
  const pos = [];
  const idx = [];
  const ring = 8;
  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const dir = normalize([next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]]);
    // 参考轴取与切线夹角最小的世界轴，避免 Frenet 帧在直线段上退化
    const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const side = normalize(cross(dir, ref));
    const up = cross(side, dir);
    for (let j = 0; j <= ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      const c = Math.cos(a) * p.radius, s2 = Math.sin(a) * p.radius;
      pos.push(
        samples[i][0] + side[0] * c + up[0] * s2,
        samples[i][1] + side[1] * c + up[1] * s2,
        samples[i][2] + side[2] * c + up[2] * s2,
      );
    }
  }
  const row = ring + 1;
  for (let i = 0; i < samples.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * row + j;
      idx.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
    }
  }
  return geometry(pos, idx);
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    out[i] = 0.5 * (
      2 * p1[i] +
      (-p0[i] + p2[i]) * t +
      (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 +
      (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3
    );
  }
  return out;
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// 三角形面积（采样密度按面积算时要用）
export function triangleArea(positions, i0, i1, i2) {
  const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
  const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
  const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return 0.5 * Math.hypot(nx, ny, nz);
}

// 表面积（采样数按面积估要用）
export function surfaceArea(geo) {
  const { positions, indices } = geo;
  let sum = 0;
  for (let t = 0; t < indices.length; t += 3) {
    sum += triangleArea(positions, indices[t], indices[t + 1], indices[t + 2]);
  }
  return sum;
}

// 包围盒（体素填充与面板显示都要）
export function boundsOf(geo) {
  const { positions } = geo;
  if (!positions.length) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      const v = positions[i + c];
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
  }
  return { min, max };
}

// 确定性抖动：几何采样里所有随机都从这里取，跨端可复现。
export function makeJitter(seed) {
  const rnd = mulberry32(seed | 0);
  return () => rnd();
}
