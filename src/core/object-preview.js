// 物体预览点：把物体的采样点按层级变换后整理成渲染缓冲（视口里看见"我建了什么"）。
//
// 为什么不用预览粒子：物体不是粒子（D2），它只在导出时变成生成程序。视口要画的是
// 「这个物体的采样点长什么样」，与真实粒子流是两回事，所以走独立缓冲，不混进 state.particles。
//
// 本模块只算数据，不碰 Three.js / DOM，可在 Node 下裸测。

import { objectsInHierarchyOrder, getObject } from './objects.js';
import { evalObject } from './object-eval.js';

// 与 constants.js 的 PARTICLE_SIZE_FACTOR 同值（**只作为上限**）。刻意不 import：
// constants.js 会连带拉起 Three.js 与 i18n，而这个模块要能在 Node 下裸测。改那里时同步这一行。
const PARTICLE_SIZE_FACTOR = 0.2;

// 预览点上限：视口预览是给人看的，不需要全量。超了按步长抽稀（与采样阶段同一策略）。
export const MAX_PREVIEW_POINTS = 20000;

/**
 * 预览里每个点该画多大（世界单位，方片的整宽）。
 *
 * **不能只用固定值**：采样密度是「每单位长度/面积几个点」，密度 8 的间距只有 0.125，
 * 而固定 0.2 的方片会互相重叠 2.5 倍。10×10×10 的立方体有 38400 个点，
 * 叠出来的就是一团白斑（而不是立方体）——用户报的「完全不像立方体」就是这个。
 *
 * 所以取「采样间距」与固定上限里更小的那个：点铺满表面但不糊，
 * `look.scale` 仍然是用户可调的整体倍数（调大才故意糊）。发射器物体没有间距概念
 * （点由发射器铺），继续用固定值。
 */
export function previewPointSize(obj) {
  const look = (obj && obj.look) || {};
  const scl = look.scale == null ? 1 : Math.abs(Number(look.scale)) || 0;
  const sampling = (obj && obj.sampling) || {};
  const density = Number(sampling.density);
  let base = PARTICLE_SIZE_FACTOR;
  if (Number.isFinite(density) && density > 0) {
    base = Math.min(base, 1 / density);
  }
  return base * scl;
}

const DEG2RAD = Math.PI / 180;

// 三层变换：先缩放、再旋转（XYZ 欧拉，与面板/脚本一致）、最后平移。
// 与 animation-eval 的粒子变换顺序保持一致（缩放 → 旋转 → 平移）。
function applyTRS(out, p, pos, rotDeg, scl) {
  const rx = rotDeg[0] * DEG2RAD, ry = rotDeg[1] * DEG2RAD, rz = rotDeg[2] * DEG2RAD;
  const sx = p[0] * scl[0], sy = p[1] * scl[1], sz = p[2] * scl[2];
  // Rx
  const y1 = sy * Math.cos(rx) - sz * Math.sin(rx);
  const z1 = sy * Math.sin(rx) + sz * Math.cos(rx);
  // Ry
  const x2 = sx * Math.cos(ry) + z1 * Math.sin(ry);
  const z2 = -sx * Math.sin(ry) + z1 * Math.cos(ry);
  // Rz
  const x3 = x2 * Math.cos(rz) - y1 * Math.sin(rz);
  const y3 = x2 * Math.sin(rz) + y1 * Math.cos(rz);
  out[0] = x3 + pos[0];
  out[1] = y3 + pos[1];
  out[2] = z2 + pos[2];
}

// 沿祖先链把点从物体局部空间带到世界空间。
//
// **顺序必须是「先子级、最后根」**：世界点 = M_根 · … · M_父 · M_子 · p。
// `applyTRS` 是「把一个变换施加到点上」，所以要按 chain（由内到外）的**正序**依次施加。
// 早先写的是倒序（先施加根、最后施加子级），那算出来是 M_子 · M_父 · M_根 ——
// 父级一转，子级的**位置偏移**就仍在世界轴上叠加（父级朝向不影响子级位置），
// 与设计文档 §4.2 写的「父物体 id（层级；**矩阵继承**）」不是一回事。
// 症状很隐蔽：只平移父级时（无旋转）两种顺序结果相同，所以层级那条测试一直是通过的。
function localToWorld(point, obj) {
  const out = [point[0], point[1], point[2]];
  const chain = [];
  const seen = new Set();
  let cur = obj;
  while (cur) {
    chain.push(cur);
    if (cur.parent == null || seen.has(cur.id)) break;
    seen.add(cur.id);
    cur = getObject(cur.parent);
  }
  // chain = [本物体, 父, 祖父…]：正序施加 = 先本物体、最后根（矩阵继承）
  for (let i = 0; i < chain.length; i++) {
    const t = chain[i].transform;
    if (!t) continue;
    const tmp = [0, 0, 0];
    applyTRS(tmp, out, t.pos || [0, 0, 0], t.rot || [0, 0, 0], t.scl || [1, 1, 1]);
    out[0] = tmp[0]; out[1] = tmp[1]; out[2] = tmp[2];
  }
  return out;
}

// 一组世界坐标点 → 渲染缓冲（位置/颜色/尺寸），供 InstancedMesh 直写。
// 颜色按物体给一个可区分的浅色调，尺寸沿用粒子尺寸因子，保证「和最终粒子一样大」。
export function buildPreviewBuffers(points, color, scale) {
  const n = points.length / 3;
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 4);
  const sizes = new Float32Array(n * 3);
  const size = PARTICLE_SIZE_FACTOR * (scale == null ? 1 : scale);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = points[i * 3];
    positions[i * 3 + 1] = points[i * 3 + 1];
    positions[i * 3 + 2] = points[i * 3 + 2];
    colors[i * 4] = color[0]; colors[i * 4 + 1] = color[1];
    colors[i * 4 + 2] = color[2]; colors[i * 4 + 3] = color[3];
    sizes[i * 3] = size; sizes[i * 3 + 1] = size; sizes[i * 3 + 2] = 1;
  }
  return { positions, colors, sizes, count: n };
}

/**
 * 单个物体自己的世界坐标采样点（**保持物体的原始点序**，不抽稀）。
 *
 * 与 `collectObjectPreview` 的区别：预览为了流畅会按步长抽稀，抽稀后
 * 「第 k 个渲染点」不再等于「物体里第 k 个点」；而编辑模式的点选必须落在
 * 物体真实的点序上（否则 `selectPoint(i)` 选中的是另一个点）。所以点选走这里。
 *
 * `timeMs`：发射器预览的时刻（§19.2）。**点选必须与画出来的是同一时刻的点**，
 * 否则用户点的是屏幕上那个点、选中的却是另一时刻它在的位置。
 *
 * @returns {{positions:Float32Array, count:number, truncated:boolean}}
 */
export function objectWorldPoints(obj, opts = {}) {
  const empty = { positions: new Float32Array(0), count: 0, truncated: false };
  if (!obj || obj.visible === false) return empty;
  const ev = evalObject(obj, opts.timeMs == null ? undefined : { timeMs: opts.timeMs });
  if (!ev || !ev.sample || !ev.sample.count) return empty;
  const src = ev.sample.positions;
  const out = new Float32Array(ev.sample.count * 3);
  const tmp = [0, 0, 0];
  for (let i = 0; i < ev.sample.count; i++) {
    tmp[0] = src[i * 3]; tmp[1] = src[i * 3 + 1]; tmp[2] = src[i * 3 + 2];
    const w = localToWorld(tmp, obj);
    out[i * 3] = w[0]; out[i * 3 + 1] = w[1]; out[i * 3 + 2] = w[2];
  }
  return { positions: out, count: ev.sample.count, truncated: !!ev.truncated };
}

/**
 * 收集所有可见物体的预览点，并直接整理成渲染缓冲。
 *
 * 返回的字段名与 `setPointsGeometry(pts, positions, colors, sizes)` 一一对应——
 * 曾经这里返回 `color`（单数）而调用处读 `colors`，结果 aColor/aSize 被塞进
 * 长度为 undefined 的数组，three 在渲染循环里才炸（且报的是 byteLength 的错，很难查）。
 * 契约统一在这里，调用方不要再自己拼缓冲。
 *
 * **逐点颜色与大小来自物体自己的 `look`**（§4.2）：预览画的就是导出会得到的东西，
 * 所以物体级外观必须在视口里看得见——只在导出里生效的外观等于让用户闭着眼调。
 *
 * @param {object} opts { maxPoints, color, edit, timeMs }
 *   `color` 是**没有外观信息的物体**的兜底色（相机/文字之类的旧模型）。
 *   `edit` 为 `{ targetId, selected:Set<number> }` 时进入编辑模式着色：
 *   目标物体的点画成控制点色、选中的点高亮、其余物体压暗（见 §7.1）。
 * @returns {{positions:Float32Array, colors:Float32Array, sizes:Float32Array,
 *            count:number, truncated:boolean, byObject:Map}}
 */
export function collectObjectPreview(opts = {}) {
  const maxPoints = opts.maxPoints == null ? MAX_PREVIEW_POINTS : opts.maxPoints;
  const color = opts.color || [0.55, 0.78, 1, 0.85];
  const edit = opts.edit || null;
  const timeMs = opts.timeMs;
  const ordered = objectsInHierarchyOrder();
  const all = [];
  // 逐点记「属于哪个物体」与「是物体里的第几个点」。抽稀时和位置一起抽，
  // 这样编辑模式的着色/高亮不会因为抽稀而错位——早先按全局缓冲下标算范围的做法
  // 一旦抽稀就全错（选中的点会亮在别的物体上）。
  const owner = [];
  const srcIdx = [];
  // 逐点的外观（颜色 / 大小因子），同样要跟着抽稀一起抽
  const lookCol = [];
  const lookScl = [];
  const byObject = new Map();

  for (const obj of ordered) {
    if (obj.visible === false) continue;
    const own = objectWorldPoints(obj, { timeMs });
    if (!own.count) continue;
    const src = own.positions;
    const start = all.length / 3;
    const lk = obj.look || {};
    const oc = Array.isArray(lk.color) && lk.color.length >= 3 ? lk.color : color;
    // 大小按**采样间距**算（见 previewPointSize 的注释）：固定 0.2 会把密集表面糊成白斑
    const os = previewPointSize(obj);
    for (let i = 0; i < own.count; i++) {
      all.push(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
      owner.push(obj.id);
      srcIdx.push(i);
      lookCol.push(oc[0], oc[1], oc[2], oc.length > 3 ? oc[3] : 1);
      lookScl.push(os);
    }
    byObject.set(obj.id, { start, count: own.count, truncated: own.truncated });
  }

  let positions = Float32Array.from(all);
  let owners = owner;
  let srcs = srcIdx;
  let cols = lookCol;
  let scls = lookScl;
  let truncated = false;
  if (positions.length / 3 > maxPoints) {
    const n = positions.length / 3;
    const keep = new Float32Array(maxPoints * 3);
    const keepOwner = new Array(maxPoints);
    const keepSrc = new Array(maxPoints);
    const keepCol = new Array(maxPoints * 4);
    const keepScl = new Array(maxPoints);
    const step = n / maxPoints;
    for (let i = 0; i < maxPoints; i++) {
      const src = Math.min(n - 1, Math.floor(i * step));
      keep[i * 3] = positions[src * 3];
      keep[i * 3 + 1] = positions[src * 3 + 1];
      keep[i * 3 + 2] = positions[src * 3 + 2];
      keepOwner[i] = owners[src];
      keepSrc[i] = srcs[src];
      keepScl[i] = scls[src];
      for (let c = 0; c < 4; c++) keepCol[i * 4 + c] = cols[src * 4 + c];
    }
    positions = keep;
    owners = keepOwner;
    srcs = keepSrc;
    cols = keepCol;
    scls = keepScl;
    truncated = true;
  }

  const count = positions.length / 3;
  // 逐点颜色/大小：物体外观（look）决定，没写的用兜底色
  const buffers = {
    positions,
    colors: Float32Array.from(cols),
    sizes: new Float32Array(count * 3),
    count,
  };
  for (let i = 0; i < count; i++) {
    // `scls[i]` 已经是最终方片整宽（`previewPointSize` 里算好了上限与用户倍数），
    // 这里**不要再乘一次** PARTICLE_SIZE_FACTOR——早先乘了两次，点是应有大小的 1/5。
    const s = scls[i] || 0;
    buffers.sizes[i * 3] = s;
    buffers.sizes[i * 3 + 1] = s;
    buffers.sizes[i * 3 + 2] = 1;
  }
  // 编辑模式着色：**只压暗、不改色**。目标物体用自己的外观色 + 更低的不透明度，
  // 其余物体更暗；真正选中的控制点仍给白色高亮（那是「选中」信号，不是整块换色）。
  //
  // ⚠️ 这里原来把目标物体的每个点写成橙色 `[1, 0.72, 0.25]`——于是「一进编辑模式整块粒子都变橙」
  // （用户反复报的）。用户的要求是「不要改成橙色，就按原样压暗」，所以改成原色 × 半透明。
  if (edit) {
    const c = buffers.colors;
    const selected = edit.selected;
    for (let i = 0; i < count; i++) {
      const isTarget = owners[i] === edit.targetId;
      if (isTarget && selected && selected.has(srcs[i])) {
        // 真正被选中的控制点：白色高亮（那是「选中」信号，不是整块换色）
        c[i * 4] = 1; c[i * 4 + 1] = 1; c[i * 4 + 2] = 1; c[i * 4 + 3] = 1;
        continue;
      }
      // **只压 alpha，RGB 一律保持这个点原本的颜色**（用户要求「不要改成橙色，就按原样压暗」）。
      // 早先这里用 `color`（收集器的默认色）整体覆盖，于是物体自己的颜色被换掉——
      // 用户看到的就是「一进编辑模式整块粒子变了颜色」（先橙、后蓝，都是这个原因）。
      c[i * 4 + 3] = c[i * 4 + 3] * (isTarget ? 0.35 : 0.12);
    }
  }
  return {
    positions,
    colors: buffers.colors,
    sizes: buffers.sizes,
    count,
    truncated,
    byObject,
  };
}
