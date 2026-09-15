// 编辑模式的**框选**判定（纯函数）。
//
// 为什么单独一个模块：判定逻辑住在 `interaction.js` 里的话，node 环境下 import 不了
// （那个文件顶层要建 WebGLRenderer），于是「框选到底选中了谁」只能靠人在浏览器里拖。
// 这里只收「每个顶点投影到屏幕后的坐标」，所以能裸测（`test/mesh-edit-select.test.js`）。
//
// **口径**（与 Blender 的框选一致，写进 docs §7.1.3.4）：
//   - 顶点：投影点落在矩形内；
//   - 边  ：**两端都**落在矩形内；
//   - 面  ：**所有顶点都**落在矩形内。
// 不做遮挡判断：框选是「穿透」的（Blender 亦然），被前面挡住的元素照样选中。
//
// 矩形用画布坐标（左上原点），与 `projectToScreen` 的输出同一套。

import { meshEdges } from './mesh.js';

/** 点是否在矩形内（含边界） */
export function pointInRect(x, y, rect) {
  return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
}

/** 把两个角点归一化成 `{x0,y0,x1,y1}`（x0 ≤ x1、y0 ≤ y1） */
export function normalizeRect(x0, y0, x1, y1) {
  return { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
}

/**
 * 框选当前元素模式下的元素。
 *
 * @param {object} mesh 可编辑网格 `{positions, faces}`
 * @param {Float64Array|number[]} screenXY 每个顶点的屏幕坐标，长度 2n（`[x0,y0,x1,y1,…]`）
 * @param {{x0:number,y0:number,x1:number,y1:number}} rect 归一化后的矩形（画布坐标）
 * @param {'vertex'|'edge'|'face'} mode 元素模式
 * @returns {number[]|string[]} 顶点下标 / 边键 / 面下标
 */
export function elementsInRect(mesh, screenXY, rect, mode) {
  const n = mesh.positions.length / 3;
  const inside = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    inside[i] = pointInRect(screenXY[i * 2], screenXY[i * 2 + 1], rect) ? 1 : 0;
  }
  if (mode === 'edge') {
    return meshEdges(mesh).filter(e => inside[e.a] && inside[e.b]).map(e => e.key);
  }
  if (mode === 'face') {
    const out = [];
    mesh.faces.forEach((f, fi) => {
      if (f.length && f.every(v => inside[v])) out.push(fi);
    });
    return out;
  }
  const out = [];
  for (let i = 0; i < n; i++) if (inside[i]) out.push(i);
  return out;
}

/**
 * 框选是否算「点了一下空白」。
 *
 * 编辑模式下左键按在空白处**同时**是两件事的入口：点一下 = 清空选择，拖一个矩形 = 框选。
 * 判定放在松手时做（按下时无从知道用户要拖还是要点），阈值取 3px：手抖 1-2px 不该变成框选。
 */
export function isClickBox(rect, threshold = 3) {
  return (rect.x1 - rect.x0) < threshold && (rect.y1 - rect.y0) < threshold;
}

/**
 * 射线 × 三角形表求交，取**最近**的一个（切割折线在网格表面取点用）。
 *
 * Möller–Trumbore：不建 three 对象、不做矩阵求逆，纯算术，所以能裸测。
 * `tris` 是世界空间的**顶点坐标扁平表** + 下标三元组（与 `mesh-edit-overlay.js` 的
 * `meshEditWorldTriangles()` 同一形状），这样调用方不必自己拼几何。
 *
 * @param {{positions:ArrayLike<number>, indices:number[]}} world 世界空间三角形表
 * @param {number[]} origin 射线起点（世界）
 * @param {number[]} dir 射线方向（世界，不必归一化）
 * @param {number} eps 面积为零的三角形会被跳过（退化面不参与求交）
 * @returns {{point:number[], distance:number, face:number, triangle:number}|null}
 */
export function rayHitTriangles(world, origin, dir, eps = 1e-12) {
  if (!world || !world.positions || !world.indices || !world.indices.length) return null;
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > eps)) return null;
  const dx = dir[0] / len, dy = dir[1] / len, dz = dir[2] / len;
  const pos = world.positions;
  let best = null;
  for (let t = 0; t + 2 < world.indices.length; t += 3) {
    const ia = world.indices[t], ib = world.indices[t + 1], ic = world.indices[t + 2];
    const ax = pos[ia * 3], ay = pos[ia * 3 + 1], az = pos[ia * 3 + 2];
    const bx = pos[ib * 3], by = pos[ib * 3 + 1], bz = pos[ib * 3 + 2];
    const cx = pos[ic * 3], cy = pos[ic * 3 + 1], cz = pos[ic * 3 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    // p = dir × e2
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < eps) continue;                       // 射线与三角形平行 / 退化面
    const inv = 1 / det;
    const tx = origin[0] - ax, ty = origin[1] - ay, tz = origin[2] - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    // q = t × e1
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist <= 0) continue;                                 // 在射线背后
    if (!best || dist < best.distance) {
      best = {
        point: [origin[0] + dx * dist, origin[1] + dy * dist, origin[2] + dz * dist],
        distance: dist,
        face: world.faceOfTri ? world.faceOfTri[t / 3] : -1,
        triangle: t / 3,
      };
    }
  }
  return best;
}
