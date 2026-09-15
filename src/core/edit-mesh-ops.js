// 可编辑网格与物体之间的**动作层**：把图元烘成网格、把改过的网格写回物体。
//
// 分工（与 `core/modes.js` / `ui/prop-panel.js` 同源的思路：规则与 UI 分开）：
//   - `core/mesh.js`：纯算法（拓扑 + 算子），不碰物体、不碰命令；
//   - 本文件：把算法接到**物体字段 + 命令栈**上（可撤销），不碰 DOM；
//   - `interaction.js` / `object-actions.js` / `prop-panel.js`：只负责把用户动作翻成这里的调用。
//
// ## 两条硬规则
//
// 1. **写入必须是新对象**：`obj.editMesh` 的求值缓存键用的是「网格数据的修订号」
//    （`mesh.js` 的 `meshRevision`，按对象身份计入 WeakMap），就地改同一份数据会让修订号不变、
//    于是视口与面板停在旧几何上。这里一律走 `cmdSetObjectField`（内部 `cloneVal` 写新对象）。
// 2. **烘网格本身也是一步可撤销的动作**：第一次进编辑模式就改了物体的几何来源，
//    用户按 Ctrl+Z 应当能回到「参数化」的状态。

import { getObject } from './objects.js';
import { evalObject, invalidateObject } from './object-eval.js';
import { applyCommand, cmdSetObjectField } from '../state/commands.js';
import {
  meshFromGeometry, serializeMesh, deserializeMesh, meshToTriangles, meshStats,
} from './mesh.js';

/**
 * 该物体当前有没有可编辑网格（坏数据当没有）。
 * @returns {object|null} 内存形式的网格 `{positions, faces}`
 */
export function editableMeshOfObject(obj) {
  if (!obj || !obj.editMesh) return null;
  return deserializeMesh(obj.editMesh);
}

/** 网格规模摘要（面板/状态行显示「N 顶点 / M 面」） */
export function editableMeshStats(obj) {
  const m = editableMeshOfObject(obj);
  if (!m) return null;
  return meshStats(m);
}

/**
 * 确保物体有一份可编辑网格：已经有就直接返回；没有就**按当前求值结果烘一份**并写进物体。
 *
 * 烘盘走的是「当前真正画出来的几何」而不是「重新按参数生成一遍」：
 *   - 有网格资产的物体，烘出来的是资产那份几何（而不是 `params.primitive` 那个盒子）；
 *   - 图物体（`obj.graph` 有节点）的几何来自图求值，也照样烘下来。
 * 这样「进编辑模式」不会悄悄换掉用户看到的东西。
 *
 * @param {string} objId
 * @param {{quiet?:boolean}} [opts] `quiet:true` 时不推撤销（供反序列化等路径用）
 * @returns {{ok:boolean, baked?:boolean, mesh?:object, reason?:string}}
 */
export function ensureEditableMesh(objId, opts = {}) {
  const obj = getObject(objId);
  if (!obj) return { ok: false, reason: 'no-object' };
  const have = editableMeshOfObject(obj);
  if (have) return { ok: true, baked: false, mesh: have };

  const ev = evalObject(obj, { timeMs: 0 });
  const geo = ev && ev.geometry;
  if (!geo || !geo.triangleCount) {
    // 没有几何产物（点云物体 / 脚本物体 / 摄像机）：没有「顶点」可编辑。
    return { ok: false, reason: 'no-geometry' };
  }
  const mesh = meshFromGeometry(geo);
  if (!mesh.faces.length) return { ok: false, reason: 'no-geometry' };
  if (!opts.quiet) {
    applyCommand(cmdSetObjectField(objId, { editMesh: serializeMesh(mesh) }, { name: 'mesh.bake', coalesce: false }));
  } else {
    obj.editMesh = serializeMesh(mesh);
  }
  invalidateObject(objId);
  return { ok: true, baked: true, mesh };
}

/**
 * 把一份新网格写回物体（可撤销的一步）。
 * @param {string} objId
 * @param {object} mesh 内存形式的网格
 * @param {{name?:string, coalesce?:boolean}} [opts] 拖动期间传 `coalesce:true` 合并成一步
 */
export function writeEditableMesh(objId, mesh, opts = {}) {
  const obj = getObject(objId);
  if (!obj) return false;
  applyCommand(cmdSetObjectField(objId, { editMesh: serializeMesh(mesh) }, {
    name: opts.name || 'mesh.edit',
    coalesce: opts.coalesce !== false,
  }));
  invalidateObject(objId);
  return true;
}

/** 清掉可编辑网格，回到参数化（面板上的「回到参数化」按钮）。可撤销。 */
export function clearEditableMesh(objId) {
  const obj = getObject(objId);
  if (!obj || !obj.editMesh) return false;
  applyCommand(cmdSetObjectField(objId, { editMesh: null }, { name: 'mesh.clear', coalesce: false }));
  invalidateObject(objId);
  return true;
}

/** 网格的三角形表（选择域/视口覆盖层要用它把元素映射到采样点） */
export function editableTriangles(obj) {
  const m = editableMeshOfObject(obj);
  return m ? meshToTriangles(m) : null;
}

/**
 * **直接**写回（不推命令）：供「已经 `pushUndo()` 过一次的模态拖动」用。
 *
 * 模态算子的撤销约定是「进入时快照一次 + 拖动期间直接写」= 一次拖动一步撤销
 * （`interaction.js` 里 `pt-grab`/`pt-rotate`/`pt-scale` 就是这么做的）。
 * 拖动期间再走命令栈会让一次拖动产生几十条命令、撤销要按几十次。
 *
 * ⚠️ 调用方必须先 `pushUndo()`，否则这次改动撤不回来。
 */
export function setEditableMeshDirect(objId, mesh) {
  const obj = getObject(objId);
  if (!obj) return false;
  obj.editMesh = serializeMesh(mesh);   // 新对象（修订号才会变，见 meshRevision）
  invalidateObject(objId);
  return true;
}