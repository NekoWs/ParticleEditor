// 物体的 UI 动作：新建、加入层级、右键菜单。
//
// 新建一律走命令（可撤销），默认参数由注册表给；物体落在「摄像机前方、过轨道枢轴」的
// 视图平面上，与绘制工具的落点习惯一致——这样新建出来的东西一定看得见。
//
// i18n 键：类型名 obj.type.<id>，图元名 obj.primitive.<name>，参数名 obj.param.<key>。

import { t, tf } from '../core/i18n.js';
import { state } from '../core/constants.js';
import { listObjectTypes, getObjectType } from '../core/object-registry.js';
import { PRIMITIVES } from '../core/geometry-primitives.js';
import { objectsInHierarchyOrder, objectDisplayName, getObject, createObject } from '../core/objects.js';
import { applyCommand, cmdCreateObject, cmdRemoveObject, cmdRenameObject, cmdSetParent } from '../state/commands.js';
import { rebuildPoints } from '../core/animation.js';
import { invalidateObject } from '../core/object-eval.js';
import { invalidateObjectPreview } from '../scene/render.js';
import { showContextMenu } from './tree.js';
import { refreshTimelineTree } from './timeline-tree.js';
import { getEditTargetId, onSelectionChanged, onObjectRemoved } from '../core/modes.js';
import { primitiveShapeKind } from '../core/create-primitive.js';

// 类型显示名。类型 id 是文件里的稳定标识，显示名走 i18n。
export function objectTypeLabel(typeId) {
  const desc = getObjectType(typeId);
  return desc ? t(desc.label) : typeId;
}

export function primitiveLabel(primitive) {
  return t('obj.primitive.' + primitive);
}

// 新建物体的落点：默认放在世界原点稍微偏一点，避免叠在一起看不见
function defaultSpawnPos() {
  const n = (state.objects && state.objects.objects) ? state.objects.objects.length : 0;
  return [n * 0.5, 0, 0];
}

/**
 * 新建一个物体。可撤销。
 * @param {string} type 注册表类型 id
 * @param {object} [opts] { params, parent, pos, name }
 * @returns {object|null} 新物体
 */
export function createObjectUI(type, opts = {}) {
  if (!getObjectType(type)) return null;
  const created = applyCommand(cmdCreateObject(type, {
    params: opts.params,
    parent: opts.parent !== undefined ? opts.parent : (state.selectedObject || null),
    pos: opts.pos || defaultSpawnPos(),
    name: opts.name,
  }));
  if (!created) return null;
  state.selectedObject = created.id;
  afterObjectChange();
  return created;
}

export function deleteObjectUI(id, confirmFn) {
  const obj = getObject(id);
  if (!obj) return;
  const doomed = [id, ...descendantsOf(id)];
  const doDelete = () => {
    state.selectedObject = null;
    applyCommand(cmdRemoveObject(id));
    afterObjectChange();
  };
  if (doomed.length > 1 && typeof confirmFn === 'function') {
    confirmFn(t('objectTree.deleteWithChildrenTitle'), tf('objectTree.deleteWithChildrenMsg', doomed.length)).then(ok => {
      if (ok) doDelete();
    });
    return;
  }
  doDelete();
}

function descendantsOf(id) {
  const out = [];
  const all = (state.objects && state.objects.objects) || [];
  const walk = (pid) => {
    for (const o of all) {
      if (o.parent === pid) { out.push(o.id); walk(o.id); }
    }
  };
  walk(id);
  return out;
}

// 结构树里的「父级」下拉：把选中物体挂到另一个物体下（拒绝成环由 objects.js 保证）
export function parentCandidates(obj) {
  return objectsInHierarchyOrder().filter(o => {
    if (o.id === obj.id) return false;
    // 不能挂到自己的后代下
    let cur = o;
    const seen = new Set();
    while (cur && cur.parent != null && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.parent === obj.id) return false;
      cur = getObject(cur.parent);
    }
    return true;
  });
}

export function setParentUI(id, parentId) {
  try {
    applyCommand(cmdSetParent(id, parentId || null));
  } catch (e) {
    return e.message;
  }
  afterObjectChange();
  return null;
}

export function renameObjectUI(id, name) {
  const obj = getObject(id);
  if (!obj || (obj.name || '') === (name || '')) return;
  applyCommand(cmdRenameObject(id, name));
  afterObjectChange();
}

// 物体集合变化后的统一收尾
export function afterObjectChange() {
  invalidateObject(null);
  invalidateObjectPreview();
  rebuildPoints();
  refreshTimelineTree();
  // 模式收尾（§7.1）：编辑目标被删掉/取消选中就退回物体模式。
  // 放在这里而不是散落到每个删除/新建入口，是因为「物体集合变了」是所有这些入口的
  // 必经之路；散着写迟早漏一个，留下「正在编辑一个已经不存在的物体」的坏状态。
  const editId = getEditTargetId();
  if (editId != null && !getObject(editId)) onObjectRemoved(editId);
  else onSelectionChanged();
  import('./object-tree.js').then(m => m.refreshObjectTree(true)).catch(() => {});
  import('./prop-panel.js').then(m => m.refreshPropPanel()).catch(() => {});
}

/**
 * 「添加」菜单：由注册表可创建类型生成，不写死任何类型名——
 * 以后加物体类型只改注册表，这里自动出现。
 */
export function showAddObjectMenu(x, y) {
  const types = listObjectTypes().filter(d => d.creatable);
  const items = [];
  for (const desc of types) {
    if (desc.id === 'mesh') {
      // 几何体按图元展开成子菜单项：选中后先建一个默认尺寸的物体，
      // 再进入**交互式新建**（拖动定底面 → 拉高 → 确认，§7.3）；
      // 不拖直接按 Esc 就留在默认尺寸上，不会出现「点了菜单什么都没发生」。
      for (const prim of PRIMITIVES) {
        items.push({
          label: t('obj.primitive.' + prim),
          action: () => startPrimitiveCreateUI(prim),
        });
      }
      continue;
    }
    items.push({ label: t(desc.label), action: () => createObjectUI(desc.id) });
  }
  showContextMenu(x, y, items);
}

/**
 * 新建图元并进入交互式定尺寸（§7.3）。
 * 曲线没有底面/高度语义（`primitiveShapeKind === 'none'`），直接建默认物体。
 */
export function startPrimitiveCreateUI(primitive) {
  const created = createObjectUI('mesh', { params: { primitive } });
  if (!created) return null;
  if (primitiveShapeKind(primitive) === 'none') return created;
  // 动态 import 打断「object-actions ↔ interaction」的循环（interaction 已经静态引了本模块）
  void import('../interaction/interaction.js')
    .then(m => m.enterPrimitiveCreate(created.id, primitive))
    .catch(() => { /* 交互层不可用时保持默认尺寸的物体 */ });
  return created;
}

// 结构树里物体行的右键菜单
export function showObjectMenu(x, y, id) {
  const obj = getObject(id);
  if (!obj) return;
  showContextMenu(x, y, [
    { label: t('common.rename'), action: () => startRenameObject(id) },
    { label: t('objectTree.setParent'), action: () => showParentMenu(x, y, id) },
    { label: t('common.delete'), action: () => deleteObjectUI(id, null) },
  ]);
}

function startRenameObject(id) {
  const rowEl = document.querySelector('.ot-row[data-objid="' + CSS.escape(id) + '"]');
  const label = rowEl && rowEl.querySelector('.ot-label');
  if (!label) return;
  const inp = document.createElement('input');
  inp.className = 'ot-rename';
  inp.type = 'text';
  inp.value = getObject(id).name || '';
  inp.maxLength = 64;
  label.replaceWith(inp);
  inp.focus();
  inp.select();
  const finish = (commit) => {
    if (commit) renameObjectUI(id, inp.value);
    else import('./object-tree.js').then(m => m.refreshObjectTree(true)).catch(() => {});
  };
  inp.addEventListener('blur', () => finish(true), { once: true });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
}

function showParentMenu(x, y, id) {
  const obj = getObject(id);
  const items = [{ label: t('objectTree.parentNone'), action: () => setParentUI(id, null) }];
  for (const cand of parentCandidates(obj)) {
    items.push({
      label: objectDisplayName(cand, (k, n) => tf(k, n)),
      action: () => setParentUI(id, cand.id),
    });
  }
  showContextMenu(x, y, items);
}

// 工具条上的「添加物体」按钮：点一下弹类型菜单（类型列表由注册表给，不写死）
export function initAddObjectMenu() {
  const btn = document.getElementById('btn-add-object');
  if (!btn) return;
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    const r = btn.getBoundingClientRect();
    showAddObjectMenu(r.left, r.bottom + 4);
  });
}

/**
 * 把一批刚生成的粒子登记成一个点云物体（D2a）。
 *
 * 绘制工具与图片/GIF 导入的产物本来是「一堆游离粒子」；v18 里它们应该同时是一个
 * 可命名、可变换、可导出的物体。迁移期粒子仍是一等对象，所以这里是**加一层登记**而不是搬运：
 * 物体记录它管哪些粒子（`params.ids`），渲染仍走粒子通道，撤销仍由调用方的 pushUndo 负责。
 *
 * @param {string[]} particleIds
 * @param {object} [opts] { name, parent }
 * @returns {object|null} 新物体
 */
export function registerPointCloud(particleIds, opts = {}) {
  const ids = (particleIds || []).filter(Boolean);
  if (ids.length === 0) return null;
  const obj = createObject('points', {
    params: { ids },
    name: opts.name,
    parent: opts.parent !== undefined ? opts.parent : null,
    pos: [0, 0, 0],
  });
  if (!obj) return null;
  state.selectedObject = obj.id;
  afterObjectChange();
  return obj;
}

// 给点云物体追加/移除成员（绘制工具连续落点时用）
export function addPointsToObject(objId, particleIds) {
  const obj = getObject(objId);
  if (!obj || obj.type !== 'points') return null;
  const ids = new Set(Array.isArray(obj.params.ids) ? obj.params.ids : []);
  for (const id of particleIds || []) if (id) ids.add(id);
  obj.params.ids = [...ids];
  invalidateObject(obj.id);
  invalidateObjectPreview();
  return obj;
}
