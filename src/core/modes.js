// 操作模式（设计依据 docs/editor-v18-design.md §7.1）。
//
// Blender 的核心交互思路是**用模式把层级分开**：同一个 `G` 在物体模式移动物体、
// 在编辑模式移动控制点。一个 `Tab` 切换，不靠模式菜单。
//
// 「模式」在这里指：**当前编辑动作作用在哪一层**。不是工具，也不是「另一个页面」——
// 视口/结构树/属性面板都还在，只是左键点中什么、`G/R/S` 改什么变了。
//
// 这一层刻意做成**纯状态 + 纯规则**（不碰 DOM）：
//   - 规则（能不能进、进去作用在谁身上）要能单测；
//   - 面板/快捷键只负责把用户动作翻译成这里的调用。
//
// ## 两条硬规则（§7.1 写死的）
//
// 1. **没有物体被选中时 `Tab` 什么都不做**，并给一行提示 —— 不能悄悄新建一个空物体再进去。
//    Blender 也是这个行为。
// 2. **模式是编辑器 UI 状态，不写进 `.pdraw`。** 打开工程一律回到物体模式。

import { state } from './constants.js';
import { getObject, objectDisplayName } from './objects.js';
import { getObjectType } from './object-registry.js';
import { t, tf } from './i18n.js';

// 模式清单。`editable` 表示这个模式下「左键点中的是物体内部的控制点」而不是物体本身。
// 绘制/姿态模式是后置的（§7.1 表里标了「后置」），先把位置留出来。
export const MODES = ['object', 'edit', 'sculpt', 'paint', 'pose'];

export const MODE_META = {
  object: { editable: false, label: 'mode.object' },
  edit: { editable: true, label: 'mode.edit' },
  sculpt: { editable: true, label: 'mode.sculpt' },
  paint: { editable: true, label: 'mode.paint' },
  pose: { editable: false, label: 'mode.pose' },
};

// 当前模式。**不进 state 的序列化字段**——它只是界面状态（见文件头的硬规则 2）。
let currentMode = 'object';
// 进入编辑类模式时锁定的那个物体。切物体 = 先退出再进入（§7.1）。
let editTargetId = null;
// 编辑模式下选中的控制点（点云下标）。物体模式下无意义。
const selectedPoints = new Set();

// —— 可编辑网格的**元素选择域**（§7.1.3）——
//
// 与上面的 `selectedPoints` 是**两套不同的下标**，绝不能混：
//   - `selectedPoints` 索引的是**采样出来的点云**（求值产物，与 `obj.pins` 配套）；
//   - 这里的三个集合索引的是 `obj.editMesh` 里的**顶点 / 边 / 面**（用户能编辑的拓扑）。
// 一个网格物体的采样点有几百个、顶点只有 8 个，混用会选中完全不相干的东西。
//
// 元素模式（顶点/边/面）对齐 Blender 的 `1`/`2`/`3`。
export const ELEMENT_MODES = ['vertex', 'edge', 'face'];
const selectedMeshVerts = new Set();
const selectedMeshEdges = new Set();     // 边键 `"a:b"`（与 mesh.js 的 edgeKey 同格式）
const selectedMeshFaces = new Set();     // 面下标
let elementMode = 'vertex';

// 模式变化订阅者。UI（模式下拉、视口提示、结构树徽标）靠它刷新，
// 而不是各自去轮询 `getMode()`——那样在切换时机上迟早不一致。
const listeners = new Set();

// 点选择的版本号。视口重建预览的签名里放它，就不用为了判断「选中的点变没变」
// 去拼接整张选中列表（几万个点时那个字符串会很大）。
let selectionVersion = 0;
export function selectionVersionOf() { return selectionVersion; }

/**
 * 订阅模式变化。返回退订函数。
 * 进入/退出编辑目标、点选择变化都会触发（`detail` 说明是哪一种）。
 */
export function onModeChanged(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyModeChanged(detail) {
  if (detail.pointsChanged) selectionVersion++;
  for (const fn of listeners) {
    try { fn({ mode: currentMode, targetId: editTargetId, ...detail }); }
    catch (e) { /* 单个订阅者出错不能影响模式本身 */ }
  }
}

export function getMode() { return currentMode; }
export function getEditTargetId() { return editTargetId; }
export function isEditableMode(mode = currentMode) { return !!(MODE_META[mode] && MODE_META[mode].editable); }

/** 编辑模式下选中的点（只读快照，调用方不要就地改） */
export function selectedPointList() { return [...selectedPoints]; }
export function selectedPointCount() { return selectedPoints.size; }
export function isPointSelected(i) { return selectedPoints.has(i); }
export function clearPointSelection() {
  if (selectedPoints.size === 0) return;
  selectedPoints.clear();
  notifyModeChanged({ pointsChanged: true });
}

export function selectPoint(i, additive = false) {
  if (!additive) selectedPoints.clear();
  selectedPoints.add(i | 0);
  notifyModeChanged({ pointsChanged: true });
}
export function deselectPoint(i) {
  if (!selectedPoints.delete(i | 0)) return;
  notifyModeChanged({ pointsChanged: true });
}
export function togglePoint(i) {
  const k = i | 0;
  if (selectedPoints.has(k)) selectedPoints.delete(k); else selectedPoints.add(k);
  notifyModeChanged({ pointsChanged: true });
}
export function selectPointRange(from, to, list) {
  const lo = Math.min(from, to), hi = Math.max(from, to);
  for (let i = lo; i <= hi; i++) if (i >= 0 && (!list || i < list)) selectedPoints.add(i);
  notifyModeChanged({ pointsChanged: true });
}

/** 模式名（已翻译）。UI 一律用这个，不要在面板里各写一份模式名。 */
export function modeLabel(mode = currentMode) {
  const meta = MODE_META[mode];
  return t(meta ? meta.label : mode);
}

// —— 网格元素选择域 ——

/** 当前元素模式（'vertex' | 'edge' | 'face'） */
export function getElementMode() { return elementMode; }

/** 切换元素模式（`1`/`2`/`3`）。切模式**清空选择**：另一类元素的下标/边键在这里没有意义。 */
export function setElementMode(mode) {
  if (!ELEMENT_MODES.includes(mode) || mode === elementMode) return false;
  elementMode = mode;
  selectedMeshVerts.clear();
  selectedMeshEdges.clear();
  selectedMeshFaces.clear();
  notifyModeChanged({ pointsChanged: true, elementMode: mode });
  return true;
}

export function selectedVertList() { return [...selectedMeshVerts]; }
export function selectedEdgeList() { return [...selectedMeshEdges]; }
export function selectedFaceList() { return [...selectedMeshFaces]; }
export function selectedVertCount() { return selectedMeshVerts.size; }
export function selectedEdgeCount() { return selectedMeshEdges.size; }
export function selectedFaceCount() { return selectedMeshFaces.size; }
/** 当前元素模式下选中的元素个数（面板/状态行用） */
export function selectedElementCount() {
  if (elementMode === 'edge') return selectedMeshEdges.size;
  if (elementMode === 'face') return selectedMeshFaces.size;
  return selectedMeshVerts.size;
}
export function isVertSelected(i) { return selectedMeshVerts.has(i | 0); }
export function isEdgeSelected(k) { return selectedMeshEdges.has(k); }
export function isFaceSelected(i) { return selectedMeshFaces.has(i | 0); }

/**
 * 选中一个元素。`additive` = Shift 加选（切换），否则替换整个选择。
 * 只动**当前元素模式**对应的那一类；其余两类保持为空（切模式时已清）。
 */
export function selectElement(id, additive = false) {
  const set = elementMode === 'edge' ? selectedMeshEdges : elementMode === 'face' ? selectedMeshFaces : selectedMeshVerts;
  const key = elementMode === 'edge' ? String(id) : (id | 0);
  if (!additive) {
    // 替换：只清当前这一类
    set.clear();
    set.add(key);
  } else if (set.has(key)) {
    set.delete(key);
  } else {
    set.add(key);
  }
  notifyModeChanged({ pointsChanged: true });
}

/** 批量选中（框选 / `A` 全选用）。`additive` = 追加而不是替换。 */
export function selectElements(ids, additive = false) {
  const set = elementMode === 'edge' ? selectedMeshEdges : elementMode === 'face' ? selectedMeshFaces : selectedMeshVerts;
  if (!additive) set.clear();
  for (const id of ids || []) set.add(elementMode === 'edge' ? String(id) : (id | 0));
  notifyModeChanged({ pointsChanged: true });
}

/** 批量取消选中（框选的 `Ctrl` 减选）。 */
export function deselectElements(ids) {
  const set = elementMode === 'edge' ? selectedMeshEdges : elementMode === 'face' ? selectedMeshFaces : selectedMeshVerts;
  let hit = false;
  for (const id of ids || []) if (set.delete(elementMode === 'edge' ? String(id) : (id | 0))) hit = true;
  if (hit) notifyModeChanged({ pointsChanged: true });
}

export function clearElementSelection() {
  if (!selectedMeshVerts.size && !selectedMeshEdges.size && !selectedMeshFaces.size) return;
  selectedMeshVerts.clear();
  selectedMeshEdges.clear();
  selectedMeshFaces.clear();
  notifyModeChanged({ pointsChanged: true });
}

/**
 * 把 `canEnterMode`/`setMode` 的拒绝结果翻成人话。
 * 拒绝原因在 `modes.js` 里只以 **i18n 键 + 参数** 的形式产生，
 * 这样「为什么按 Tab 没反应」的文案能跟着语言走。
 */
export function refusalText(res) {
  if (!res || res.ok) return '';
  if (!res.reasonKey) return res.reason || '';
  return tf(res.reasonKey, ...(res.reasonArgs || []));
}

/**
 * 当前模式作用的对象。
 * 编辑类模式返回进入时锁定的那个（哪怕结构树选中已经变了）；
 * 物体模式返回结构树选中的那个。
 */
export function modeTarget() {
  const id = isEditableMode() ? editTargetId : state.selectedObject;
  return id == null ? null : getObject(id);
}

/**
 * 能不能进入某个模式。返回 `{ok, reasonKey?, reasonArgs?}`。
 *
 * 规则集中在这里，是为了让「为什么按 Tab 没反应」有明确答案，
 * 而不是让每个调用点各写一遍条件（那样迟早不一致）。
 */
export function canEnterMode(mode) {
  if (!MODES.includes(mode)) return { ok: false, reasonKey: 'mode.unknown', reasonArgs: [mode] };
  if (mode === 'object') return { ok: true };
  const target = getObject(state.selectedObject);
  if (!target) {
    // §7.1 第一条硬规则：无选中时 Tab 什么都不做
    return { ok: false, reasonKey: 'mode.needSelection' };
  }
  if (target.locked) return { ok: false, reasonKey: 'mode.locked' };
  if (isEditableMode(mode)) {
    // 这些模式作用在物体内部几何上，所以物体必须真能产出点
    const desc = getObjectType(target.type);
    if (desc && desc.outputs !== 'geometry') {
      return { ok: false, reasonKey: 'mode.noGeometry', reasonArgs: [objectDisplayName(target)] };
    }
  }
  return { ok: true };
}

/**
 * 切换模式。**唯一**改模式的入口——面板、快捷键、下拉都走它。
 *
 * @param {string} mode
 * @returns {{ok:boolean, mode:string, reasonKey?:string, reasonArgs?:string[], changed?:boolean}}
 */
export function setMode(mode) {
  const check = canEnterMode(mode);
  if (!check.ok) {
    return { ok: false, mode: currentMode, reasonKey: check.reasonKey, reasonArgs: check.reasonArgs, changed: false };
  }
  const prev = currentMode;
  currentMode = mode;
  // 进/出编辑类模式都要**重置点选择**：点选择的含义是「当前这个物体里的第几个点」，
  // 一旦目标变了（或者根本没有目标了）就不成立。早先这里按 prev/mode 的组合写了三条
  // 条件，其实只有「任何一次跨模式切换」这一个判据，反而容易漏。
  if (prev !== mode) {
    selectedPoints.clear();
    // 元素选择与点选择同理：它属于「某个物体的某个元素」，跨模式切换就不成立
    clearElementSelectionSilently();
    // 进入编辑类模式时锁定目标；回到物体模式时解锁
    editTargetId = isEditableMode(mode) ? state.selectedObject : null;
    notifyModeChanged({ changed: true });
  }
  return { ok: true, mode, changed: prev !== mode };
}

/**
 * `Tab` 的语义：物体模式 → 编辑模式；编辑类模式 → 物体模式。
 * 无选中时**什么都不做**（返回 ok:false + 原因），由调用方给提示。
 */
export function toggleEditMode() {
  if (currentMode === 'object') return setMode('edit');
  return setMode('object');
}

/**
 * 结构树/视口改变选中物体时调用。
 * 编辑类模式下切换活动物体 = 先退出再进入（§7.1），本函数负责这件事。
 * @returns {{mode:string, changed:boolean, exited?:boolean}}
 */
export function onSelectionChanged() {
  if (!isEditableMode()) return { mode: currentMode, changed: false };
  const target = getObject(state.selectedObject);
  if (!target) {
    // 选中的物体没了/被取消选中 → 退回物体模式
    setMode('object');
    return { mode: currentMode, changed: true, exited: true };
  }
  if (target.id !== editTargetId) {
    // 换物体：重新锁到新目标并清空点选择
    editTargetId = target.id;
    selectedPoints.clear();
    clearElementSelectionSilently();
    notifyModeChanged({ retargeted: true });
    return { mode: currentMode, changed: true };
  }
  return { mode: currentMode, changed: false };
}

/** 物体被删除时调用：如果它正是编辑目标，退回物体模式 */
export function onObjectRemoved(id) {
  if (editTargetId != null && editTargetId === id) {
    setMode('object');
    return true;
  }
  return false;
}

/**
 * 复位模式状态：回到物体模式、清空编辑目标与点选择。
 * 打开/新建工程时调用（模式是 UI 状态，不进 `.pdraw`，§7.1 硬规则 2）。
 */
export function resetModes() {
  currentMode = 'object';
  editTargetId = null;
  selectedPoints.clear();
  clearElementSelectionSilently();
  elementMode = 'vertex';
  notifyModeChanged({ reset: true });
}

/** 清空元素选择但**不发通知**（供已经在发通知的路径内部使用，避免一次切换发两次） */
function clearElementSelectionSilently() {
  selectedMeshVerts.clear();
  selectedMeshEdges.clear();
  selectedMeshFaces.clear();
}

/** 纯测试用：退订全部订阅者 */
export function _clearModeListeners() { listeners.clear(); }

