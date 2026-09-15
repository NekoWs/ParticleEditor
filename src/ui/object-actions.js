// 物体的 UI 动作：新建、加入层级、右键菜单。
//
// 新建一律走命令（可撤销），默认参数由注册表给；物体落在「摄像机前方、过轨道枢轴」的
// 视图平面上，与绘制工具的落点习惯一致——这样新建出来的东西一定看得见。
//
// i18n 键：类型名 obj.type.<id>，图元名 obj.primitive.<name>，参数名 obj.param.<key>。

import { t, tf } from '../core/i18n.js';
import { state } from '../core/constants.js';
import { listObjectTypes, getObjectType } from '../core/object-registry.js';
import { PRIMITIVES, QUICK_PRIMITIVES } from '../core/geometry-primitives.js';
import {
  objectsInHierarchyOrder, objectDisplayName, getObject, createObject, serializeObjects,
  isInstance, instanceDefinition,
} from '../core/objects.js';
import {
  applyCommand, cmdCreateObject, cmdRemoveObject, cmdRenameObject, cmdSetParent, cmdSetObjectField,
  beginTransaction, endTransaction, abortTransaction,
} from '../state/commands.js';
import { serializeMeshAssets, findMeshAsset, addSerializedMeshAsset } from '../core/mesh-registry.js';
import {
  makeLibraryItem, checkRequirements, libraryIndex, compareVersions,
} from '../core/asset-library.js';
import { rebuildPoints } from '../core/animation.js';
import { invalidateObject } from '../core/object-eval.js';
import { invalidateObjectPreview } from '../scene/render.js';
import {
  editableMeshOfObject, writeEditableMesh, clearEditableMesh,
} from '../core/edit-mesh-ops.js';
import {
  extrudeFaces, insetFaces, bevelEdges, bevelVertices, loopCut, knifeByPlane, subdivideFaces,
  mergeVertices, dissolveEdges, flipFaces, deleteFaces, faceNormal,
} from '../core/mesh.js';
import {
  getElementMode, setElementMode, selectedFaceList, selectedEdgeList, selectedVertList,
  selectedElementCount, clearElementSelection, selectElements,
} from '../core/modes.js';
import { modalAlert } from './ui.js';
import { showContextMenu } from './tree.js';
import { refreshTimelineTree } from './timeline-tree.js';
import { getEditTargetId, onSelectionChanged, onObjectRemoved } from '../core/modes.js';
import { primitiveShapeKind } from '../core/create-primitive.js';
import { copyObjectSubtree } from '../core/object-copy.js';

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
  // 父级要**校验存在**：撤销/删除之后 state.selectedObject 可能还指着已经不存在的物体，
  // 直接传下去会让 cmdCreateObject 以「父物体不存在」失败——表现出来就是「撤销之后创建不出物体了」。
  const sel = state.selectedObject;
  const parentFallback = (sel && getObject(sel)) ? sel : null;
  const created = applyCommand(cmdCreateObject(type, {
    params: opts.params,
    parent: opts.parent !== undefined ? opts.parent : parentFallback,
    pos: opts.pos || defaultSpawnPos(),
    name: opts.name,
  }));
  if (!created) return null;
  state.selectedObject = created.id;
  afterObjectChange();
  return created;
}

/**
 * 把一个物体打包成资产库条目（§9）。物体的完整描述 + 它引用的网格资产内容一起进条目，
 * 所以条目**自包含**：插进别的工程就能用，不需要额外文件。
 *
 * @param {string} objId
 * @param {{id?:string, version?:string, name?:string}} [meta]
 * @returns {{ok:boolean, item?:object, reason?:string}}
 */
export function packObjectAsLibraryItem(objId, meta = {}) {
  const obj = getObject(objId);
  if (!obj) return { ok: false, reason: '物体不存在' };
  // 单行序列化：库条目是一个物体，不该把整个场景带进去
  const all = serializeObjects().rows;
  const row = all.find(r => r.id === objId);
  if (!row) return { ok: false, reason: '物体数据不完整' };
  // 它引用的网格资产（当前只可能是直接引用；图里的几何源节点以后也要一起带上）
  const meshes = [];
  if (obj.meshAsset) {
    const a = findMeshAsset(obj.meshAsset);
    if (a) meshes.push(serializeMeshAssets().find(m => m.id === a.id) || { id: a.id, name: a.name, data: a.data, vertices: a.vertices, triangles: a.triangles });
  }
  const built = makeLibraryItem(row, { ...meta, name: meta.name || objectDisplayName(obj), meshes });
  if (!built.ok) return built;
  // 条目 id 已存在同版本时明确拒绝（否则库里会有两条一模一样的，用户以为坏掉了）
  const dup = (state.assetLib.items || []).find(x => x.id === built.item.id && x.version === built.item.version);
  if (dup) return { ok: false, reason: tf('lib.dupItem', built.item.id, built.item.version) };
  state.assetLib.items.push(built.item);
  return { ok: true, item: built.item };
}

/**
 * 把库条目插进场景：新建一个物体（新 id、不挂父级），并把条目里的网格资产补进本工程。
 * 走命令栈，所以「插入」是可撤销的一步。
 *
 * @param {string} itemId
 * @param {string} [version] 不传则用库里该 id 的最新版本
 * @returns {{ok:boolean, obj?:object, reason?:string}}
 */
export function insertLibraryItemUI(itemId, version) {
  const it = findLibraryItem(state.assetLib, itemId, version);
  if (!it) return { ok: false, reason: '找不到这个库条目' };
  // 依赖校验：缺依赖就明确拒绝（不静默插进来一个缺一半的东西）
  const chk = checkRequirements(it, libraryIndex(state.assetLib));
  if (!chk.ok) {
    const names = [...chk.missing.map(m => m.id), ...chk.mismatched.map(m => `${m.id}(需要 ${m.version}，现有 ${m.have})`)];
    return { ok: false, reason: tf('lib.missingDeps', names.join('、')) };
  }
  // 先补网格资产：条目里的资产 id 可能与本工程已有冲突，冲突时**另起一个 id**，
  // 免得把本工程正在用的资产内容覆盖掉（覆盖了别的物体就跟着变了）。
  const remap = new Map();
  for (const m of it.meshes || []) {
    if (!m || !m.id || !m.data) continue;
    const have = findMeshAsset(m.id);
    if (have && JSON.stringify(have.data) === JSON.stringify(m.data)) continue;   // 完全一样，直接复用
    let id = m.id;
    if (have) {
      id = m.id + '-' + Math.random().toString(36).slice(2, 6);
    }
    addSerializedMeshAsset(m, { id });
    remap.set(m.id, id);
  }
  const srcRow = it.obj || {};
  const meshAsset = srcRow.meshAsset ? (remap.get(srcRow.meshAsset) || srcRow.meshAsset) : null;
  const created = applyCommand(cmdCreateObject(srcRow.type, {
    params: srcRow.params,
    pos: defaultSpawnPos(),
    name: srcRow.name,
  }));
  if (!created) return { ok: false, reason: '插入失败（物体类型未注册？）' };
  // 其余字段在命令之外补齐（它们都是纯数据，且这里刚建好、没有别的引用）
  const live = getObject(created.id);
  if (live) {
    if (srcRow.sampling) live.sampling = { ...srcRow.sampling };
    if (srcRow.look) live.look = { ...srcRow.look, color: (srcRow.look.color || []).slice() };
    if (srcRow.transform) live.transform = { ...live.transform, ...srcRow.transform };
    if (srcRow.emitter) live.emitter = JSON.parse(JSON.stringify(srcRow.emitter));
    if (srcRow.behaviors) live.behaviors = JSON.parse(JSON.stringify(srcRow.behaviors));
    if (srcRow.graph) live.graph = JSON.parse(JSON.stringify(srcRow.graph));
    if (srcRow.pins) live.pins = JSON.parse(JSON.stringify(srcRow.pins));
    if (srcRow.editMesh) live.editMesh = JSON.parse(JSON.stringify(srcRow.editMesh));
    if (meshAsset) live.meshAsset = meshAsset;
    invalidateObject(created.id);
  }
  state.selectedObject = created.id;
  afterObjectChange();
  return { ok: true, obj: created };
}

/** 在库里找条目：给了版本就精确匹配，否则取该 id 的最高版本 */
export function findLibraryItem(lib, id, version) {
  const items = ((lib && lib.items) || []).filter(x => x.id === id);
  if (!items.length) return null;
  if (version) return items.find(x => x.version === version) || null;
  return items.slice().sort((a, b) => compareVersions(b.version, a.version))[0];
}

/**
 * 复制/阵列的 UI 包装：数据搬运在 `core/object-copy.js`（纯逻辑，可在 Node 下裸测），
 * 这里只负责「选中所建的第一个」与刷新面板/结构树/预览。
 */
export function duplicateObjectUI(id, opts = {}) {
  const r = copyObjectSubtree(id, opts);
  if (!r.ok) return r;
  if (r.created && r.created.length) state.selectedObject = r.created[0].id;
  for (const o of r.created || []) invalidateObject(o.id);
  afterObjectChange();
  return r;
}

export function deleteObjectUI(id, confirmFn) {  const obj = getObject(id);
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
  // 描边的缓存键只含「物体 id + 求值指纹 + 层级变换」，**不含网格资产的内容**，
  // 所以换资产/导入模型这类改动必须显式作废（与预览签名同一类问题）。
  // **动态 import**：`scene/selection-outline.js` 会拉起 `scene.js`（建 WebGLRenderer），
  // 静态引进来会让「纯逻辑」测试套件（points-object / timeline-object）当场挂掉
  // （document.createElementNS is not a function）——object-eval 的 DOM-free 承诺就是这么破的。
  import('../scene/selection-outline.js').then(m => m.invalidateSelectionOutline()).catch(() => {});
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
 * 工具栏「+」按钮的菜单：**只列最常用的五种几何体**（长方体/锥体/柱体/经纬球/棱角球）。
 *
 * 为什么与 Shift+A 的完整菜单分开：工具栏那个按钮是「快速建一个常见几何体」，
 * 一屏能读完才有意义；完整清单（含平面/环体/曲线/文本/点云/摄像机）在 Shift+A 里。
 * 两个入口、两套清单是有意的（见 §13.1.3）。清单本身在 geometry-primitives.js（可单测）。
 */
export function showAddObjectMenu(x, y) {
  const items = QUICK_PRIMITIVES.map(prim => ({
    label: t('obj.primitive.' + prim),
    action: () => startPrimitiveCreateUI(prim),
  }));
  showContextMenu(x, y, items);
}

/**
 * Shift+A 的「添加」菜单：Blender 的完整添加清单。所有「能新增的东西」都在这里，
 * 包括摄像机与文字——它们以前是两种视口工具，现在与 Blender 一致地归到添加菜单。
 *
 * 图元按 Blender 的做法收进「网格 ▸」子菜单（否则八项会把菜单撑成一整屏）。
 */
export function showAddMenu(x, y) {
  const meshItems = PRIMITIVES.map(prim => ({
    label: t('obj.primitive.' + prim),
    action: () => startPrimitiveCreateUI(prim),
  }));
  const items = [
    { label: t('add.mesh'), submenu: meshItems },
    null,
    { label: t('add.text'), action: () => addTextAtViewCenterUI() },
    { label: t('add.points'), action: () => createObjectUI('points') },
    { label: t('add.camera'), action: () => addCameraAtViewCenterUI() },
  ];
  showContextMenu(x, y, items);
}

/**
 * 视口右键菜单（§13.2：右键不再是平移，而是上下文菜单）。
 * 有选中物体时给出一整套物体操作，空选时只给「添加 / 全选」——
 * 菜单项跟着「现在能对什么做事」变，而不是把所有项都列出来再置灰一半。
 */
export function showViewportContextMenu(x, y) {
  if (getEditTargetId() != null) {
    showContextMenu(x, y, editModeContextItems());
    return;
  }
  const items = [
    { label: t('menu.addEllipsis'), action: () => showAddMenu(x, y) },
    null,
    { label: t('menu.selectAll'), action: () => import('../interaction/interaction.js').then(m => m.selectAll()).catch(() => {}) },
  ];
  const id = state.selectedObject;
  const obj = id ? getObject(id) : null;
  if (obj) {
    items.push(
      null,
      { label: t('ctx.duplicate'), action: () => duplicateObjectUI(id) },
      { label: t('obj.array'), submenu: arraySubmenu(x, y, id) },
      { label: t('ctx.parent'), submenu: parentSubmenu(id) },
      {
        label: t('ctx.instance'),
        submenu: isInstance(obj)
          ? [{ label: t('obj.unlinkInstance'), action: () => unlinkInstanceUI(id) }]
          : [{ label: t('obj.makeInstance'), action: () => createInstanceUI(id) }],
      },
      null,
      { label: t('common.rename'), action: () => startRenameObject(id) },
      { label: t('ctx.resetTransform'), action: () => resetObjectTransformUI(id) },
      null,
      { label: t('common.delete'), danger: true, action: () => deleteObjectUI(id, null) },
    );
  }
  showContextMenu(x, y, items);
}

/**
 * 编辑模式下的右键菜单（§7.1.3）：元素模式切换 + 网格算子 + 选择。
 *
 * 算子清单就是用户点名要的那几个：挤出 / 内插面 / 倒角 / 环切 / 切割，
 * 外加 Blender 里最常用的几个基础编辑（细分 / 合并顶点 / 删除面 / 溶解边 / 翻转面）。
 *
 * **每个算子都只作用于当前选中元素**，而且**该元素模式不适用时置灰并给出原因**
 * （比如「挤出」需要面模式）——不做「点了没反应」那种半接入状态。
 */
function editModeContextItems() {
  const target = getEditTargetId() != null ? getObject(getEditTargetId()) : null;
  const pinned = target && target.pins && target.pins.idx ? target.pins.idx.length : 0;
  const mesh = target ? editableMeshOfObject(target) : null;
  if (!mesh) {
    // 还没有可编辑网格（点云/摄像机）：保留原来的控制点菜单
    return [
      { label: t('menu.selectAll'), action: () => import('../interaction/interaction.js').then(m => m.editSelectAll()).catch(() => {}) },
      { label: t('ctx.selectNone'), action: () => import('../core/modes.js').then(m => m.clearPointSelection()).catch(() => {}) },
      null,
      {
        label: tf('obj.pinsCount', pinned),
        disabled: pinned === 0,
        action: () => {
          if (!target) return;
          applyCommand(cmdSetObjectField(target.id, { pins: null }, { name: 'pins.clear', coalesce: false }));
          invalidateObject(target.id);
          invalidateObjectPreview();
          rebuildPoints();
        },
      },
    ];
  }

  const mode = getElementMode();
  const faceSel = selectedFaceList();
  const edgeSel = selectedEdgeList();
  const vertSel = selectedVertList();
  return [
    {
      header: t('mesh.elementMode'),
      // 元素模式：1/2/3 与这里的三个单选项是同一件事
    },
    { label: (mode === 'vertex' ? '● ' : '○ ') + t('mode.el.vertex'), action: () => setElementMode('vertex') },
    { label: (mode === 'edge' ? '● ' : '○ ') + t('mode.el.edge'), action: () => setElementMode('edge') },
    { label: (mode === 'face' ? '● ' : '○ ') + t('mode.el.face'), action: () => setElementMode('face') },
    null,
    { label: t('menu.selectAll'), action: () => import('../interaction/interaction.js').then(m => m.meshSelectAll()).catch(() => {}) },
    { label: t('ctx.selectNone'), action: () => clearElementSelection() },
    null,
    { header: t('mesh.ops') },
    {
      label: t('mesh.op.extrude'),
      disabled: mode !== 'face' || faceSel.length === 0,
      action: () => runMeshOp(target, 'extrude'),
    },
    {
      label: t('mesh.op.inset'),
      disabled: mode !== 'face' || faceSel.length === 0,
      action: () => runMeshOp(target, 'inset'),
    },
    {
      label: t('mesh.op.bevel'),
      disabled: (mode === 'face') || (mode === 'vertex' ? vertSel.length === 0 : edgeSel.length === 0),
      action: () => runMeshOp(target, 'bevel'),
    },
    {
      label: t('mesh.op.loopCut'),
      disabled: mode !== 'edge' || edgeSel.length === 0,
      action: () => runMeshOp(target, 'loopCut'),
    },
    {
      // 切割两条路：**交互式折线**（Blender 的 K：在网格上点几下画切线，回车切开）是主入口，
      // 「沿视线投影平面」那条一步切完的旧路保留成第二项（选中元素的重心 + 视线方向定平面）。
      label: t('mesh.op.knife'),
      disabled: !target,
      action: () => runMeshOp(target, 'knife'),
    },
    {
      label: t('mesh.op.knifePlane'),
      disabled: selectedElementCount() === 0,
      action: () => runMeshOp(target, 'knifePlane'),
    },
    null,
    {
      label: t('mesh.op.subdivide'),
      disabled: mode !== 'face' || faceSel.length === 0,
      action: () => runMeshOp(target, 'subdivide'),
    },
    {
      label: t('mesh.op.merge'),
      disabled: mode !== 'vertex' || vertSel.length < 2,
      action: () => runMeshOp(target, 'merge'),
    },
    {
      label: t('mesh.op.dissolve'),
      disabled: mode !== 'edge' || edgeSel.length === 0,
      action: () => runMeshOp(target, 'dissolve'),
    },
    {
      label: t('mesh.op.flip'),
      disabled: mode !== 'face' || faceSel.length === 0,
      action: () => runMeshOp(target, 'flip'),
    },
    {
      label: t('mesh.op.deleteFaces'),
      disabled: mode !== 'face' || faceSel.length === 0,
      danger: true,
      action: () => runMeshOp(target, 'deleteFaces'),
    },
    null,
    { label: t('mesh.backToParams'), danger: true, action: () => { if (target) { clearEditableMesh(target.id); afterObjectChange(); } } },
  ];
}

/**
 * 跑一个网格算子（菜单入口）。
 *
 * **带参数的算子（挤出/内插面/倒角/环切）进「就地调参」模态**（§7.1.3.5）：菜单点下去之后
 * 鼠标左右移动改量、直接输数字给精确值、回车确认、Esc 取消——Blender 就是这个手感。
 * 早先是「按默认量直接应用」，用户没法控制量级（只能做完再撤销重来）。
 *
 * 其余算子（细分/合并/溶解/翻转/删除）没有参数，仍然一步做完 —— 它们都：读网格 → 应用 →
 * **一步可撤销地写回** → 把新生成的面/点选中（Blender 的算子也是这个行为）。
 */
function runMeshOp(obj, op) {
  const mesh = editableMeshOfObject(obj);
  if (!mesh) return;
  const mode = getElementMode();
  const faces = selectedFaceList();
  const edges = selectedEdgeList();
  const verts = selectedVertList();
  // 参数算子 + 交互式切割：交给交互层开模态（动态 import 打断 object-actions ↔ interaction 的静态环）
  if (op === 'extrude' || op === 'inset' || op === 'bevel' || op === 'loopCut' || op === 'knife') {
    const needSel = (op === 'extrude' || op === 'inset') ? faces.length : (op === 'loopCut' ? edges.length === 1 : (op === 'knife' ? true : (edges.length || verts.length)));
    if (!needSel) return;
    const fn = op === 'loopCut' ? 'enterMeshLoopCut' : (op === 'knife' ? 'enterMeshKnife' : 'enterMeshOp');
    void import('../interaction/interaction.js')
      .then(m => m[fn](op === 'loopCut' || op === 'knife' ? {} : op))
      .catch(() => { /* 交互层不可用时什么都不做（不留下半截状态） */ });
    return;
  }
  let res = null;
  let selectWhat = null;
  try {
    if (op === 'knifePlane') { res = knifeByViewPlane(obj, mesh); }
    else if (op === 'subdivide') { res = subdivideFaces(mesh, faces); selectWhat = { mode: 'face', ids: res.newFaces }; }
    else if (op === 'merge') { res = mergeVertices(mesh, verts); }
    else if (op === 'dissolve') { res = dissolveEdges(mesh, edges); }
    else if (op === 'flip') { res = flipFaces(mesh, faces); }
    else if (op === 'deleteFaces') { res = deleteFaces(mesh, faces); }
  } catch (e) {
    void modalAlert(t('mesh.opFailed'), String(e && e.message || e));
    return;
  }
  if (!res || !res.mesh) return;
  writeEditableMesh(obj.id, res.mesh, { name: 'mesh.' + op, coalesce: false });
  if (selectWhat) { setElementMode(selectWhat.mode); selectElements(selectWhat.ids); }
  afterObjectChange();
}

/** 挤出的默认位移：沿**选中面的平均法线**外移「边长的 1/4」——模态起点的量级提示 */
function extrudeDelta(obj, mesh, faces) {
  const n = faces.length ? faceNormal(mesh, mesh.faces[faces[0]]) : [0, 1, 0];
  const scale = meshScaleHint(mesh);
  return n.map(v => v * scale);
}
/** 内插量的默认值：最小边的 1/4 左右 */
function insetAmount(obj, mesh, faces) {
  return Math.max(1e-3, meshScaleHint(mesh) * 0.25);
}
function bevelAmount(obj, mesh) { return Math.max(1e-3, meshScaleHint(mesh) * 0.2); }
/** 网格尺度提示：包围盒最长边的 1/4（默认算子的量级都按它给，避免在大小物体上量级失衡） */
function meshScaleHint(mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  return span * 0.25;
}

/** 切割：用「过选中元素重心、法线为视线方向」的平面切（= Blender 的投影切割内核）。
 *  视线方向要从 interaction.js 取（那里有 camera），所以走动态 import。 */
function knifeByViewPlane(obj, mesh) {
  // 重心：用选中元素涉及的顶点（顶点 / 边 / 面三种模式都能算）
  const pts = selectedElementCentroidLocal(obj, mesh);
  const plane = { origin: pts, normal: viewDirNormal() };
  return knifeByPlane(mesh, plane);
}

/** 选中元素在**局部**空间的近似重心（切割平面过它） */
function selectedElementCentroidLocal(obj, mesh) {
  const mode = getElementMode();
  const idx = new Set();
  if (mode === 'face') for (const fi of selectedFaceList()) { const f = mesh.faces[fi]; if (f) for (const v of f) idx.add(v); }
  else if (mode === 'edge') for (const k of selectedEdgeList()) { const [a, b] = k.split(':').map(Number); idx.add(a); idx.add(b); }
  else for (const v of selectedVertList()) idx.add(v);
  if (!idx.size) {
    // 没选中任何元素时用网格中心（切割仍然有意义：把整个网格切开）
    let c = [0, 0, 0];
    for (let i = 0; i < mesh.positions.length; i += 3) { c[0] += mesh.positions[i]; c[1] += mesh.positions[i + 1]; c[2] += mesh.positions[i + 2]; }
    const n = mesh.positions.length / 3 || 1;
    return c.map(v => v / n);
  }
  const c = [0, 0, 0];
  for (const v of idx) { c[0] += mesh.positions[v * 3]; c[1] += mesh.positions[v * 3 + 1]; c[2] += mesh.positions[v * 3 + 2]; }
  return c.map(x => x / idx.size);
}

let _viewDir = null;   // 由 interaction.js 注入（避免 object-actions 直接拉 scene.js）
/** interaction.js 在初始化时把「当前视线方向」的取法注入进来 */
export function setViewDirProvider(fn) { _viewDir = fn; }
function viewDirNormal() { return _viewDir ? _viewDir() : [0, 1, 0]; }

function arraySubmenu(x, y, id) {
  const axes = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
  const items = [];
  for (const [name, dir] of Object.entries(axes)) {
    for (const n of [3, 5, 10]) {
      items.push({
        label: tf('obj.arrayItem', name, n),
        action: () => duplicateObjectUI(id, { count: n, offset: dir.map(v => v * 2) }),
      });
    }
  }
  return items;
}

function parentSubmenu(id) {
  const obj = getObject(id);
  if (!obj) return [];
  const items = [{ label: t('objectTree.parentNone'), action: () => setParentUI(id, null) }];
  for (const cand of parentCandidates(obj)) {
    items.push({ label: objectDisplayName(cand, (k, n) => tf(k, n)), action: () => setParentUI(id, cand.id) });
  }
  return items;
}

/** 重置物体变换（位置/旋转/缩放回默认）。可撤销。 */
export function resetObjectTransformUI(id) {
  const obj = getObject(id);
  if (!obj || !obj.transform) return;
  applyCommand(cmdSetTransform(id, {
    pos: [0, 0, 0], rot: [0, 0, 0], scl: [1, 1, 1],
  }, { name: 'obj.resetTransform', coalesce: false }));
  invalidateObject(id);
  afterObjectChange();
}

// 摄像机与文字的落点在 interaction.js（那里才有视图平面与相机状态）。
// 动态 import 打断「object-actions ↔ interaction」的循环（interaction 静态引了本模块）。
function addCameraAtViewCenterUI() {
  void import('../interaction/interaction.js').then(m => m.addCameraAtViewCenter()).catch(() => {});
}

function addTextAtViewCenterUI() {
  void import('../interaction/interaction.js').then(m => m.addTextAtViewCenter()).catch(() => {});
}

/**
 * 从添加菜单里选一个图元 → **切换到「创建工具」**（§7.3，用户要求，对齐 Blender 的 Add Cube）。
 *
 * 这一步**不建任何物体**：早先是菜单一点就建好一个默认尺寸的物体再进「跟随鼠标改尺寸」的模态，
 * 于是「点完菜单、鼠标一动就冒出一个大方块」（用户直接报了这是明显错误）。
 * 现在物体在视口里左键按下那一刻才建，见 `interaction.js` 的 `spawnPendingPrimitive`。
 */
export function startPrimitiveCreateUI(primitive) {
  void import('../interaction/interaction.js')
    .then(m => m.beginPrimitiveTool(primitive))
    .catch(() => { /* 交互层不可用时什么都不做（不留下半截状态） */ });
}

// 结构树里物体行的右键菜单
export function showObjectMenu(x, y, id) {
  const obj = getObject(id);
  if (!obj) return;
  const items = [
    { label: t('common.rename'), action: () => startRenameObject(id) },
    { label: t('objectTree.setParent'), action: () => showParentMenu(x, y, id) },
    { label: t('obj.duplicate'), action: () => duplicateObjectUI(id) },
    { label: t('obj.array'), action: () => showArrayMenu(x, y, id) },
  ];
  // 实例相关（§4.3）：定义物体能「建实例」，实例能「断开链接」转成独立副本
  if (isInstance(obj)) {
    items.push({ label: t('obj.unlinkInstance'), action: () => unlinkInstanceUI(id) });
  } else {
    items.push({ label: t('obj.makeInstance'), action: () => createInstanceUI(id) });
  }
  items.push({ label: t('common.delete'), action: () => deleteObjectUI(id, null) });
  showContextMenu(x, y, items);
}

/**
 * 由定义物体建一个**实例**（§4.3）：形状/采样/外观/图都跟着定义走，只有位置与名字是自己的。
 * 改定义 → 所有实例一起变；这是「阵列/克隆」与「一份资产多处使用」的基础。
 */
export function createInstanceUI(defId) {
  const def = getObject(defId);
  if (!def || isInstance(def)) return null;
  const created = applyCommand(cmdCreateObject(def.type, {
    params: {},
    parent: def.parent !== undefined ? def.parent : null,
    pos: defaultSpawnPos(),
    name: (def.name || objectDisplayName(def)) + ' ' + t('obj.instance'),
  }));
  if (!created) return null;
  const live = getObject(created.id);
  if (live) live.instanceOf = def.id;
  state.selectedObject = created.id;
  afterObjectChange();
  return created;
}

/**
 * 断开链接：把实例转成独立副本（把定义的数据拷进自己，清掉 instanceOf）。
 * 之后它的改动不再影响任何人、定义改了它也不跟。
 */
export function unlinkInstanceUI(id) {
  const obj = getObject(id);
  if (!obj || !isInstance(obj)) return { ok: false, reason: 'not-an-instance' };
  const def = instanceDefinition(obj);
  beginTransaction('obj.unlink');
  try {
    if (def) {
      const patch = {};
      for (const f of ['params', 'sampling', 'look', 'graph', 'behaviors', 'emitter', 'meshAsset', 'pins']) {
        const v = def[f];
        if (v !== undefined && v !== null) patch[f] = JSON.parse(JSON.stringify(v));
      }
      applyCommand(cmdSetObjectField(id, patch, { name: 'obj.unlink', coalesce: false }));
    }
    applyCommand(cmdSetObjectField(id, { instanceOf: null, overrides: {} }, { name: 'obj.unlink', coalesce: false }));
  } catch (e) {
    abortTransaction();
    return { ok: false, reason: e && e.message ? e.message : String(e) };
  }
  endTransaction();
  invalidateObject(id);
  afterObjectChange();
  return { ok: true };
}

// 阵列：份数 × 位移。给几个常用方向与份数，避免为了「摆一排」去写数值框。
function showArrayMenu(x, y, id) {
  const items = [];
  const axes = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
  for (const [name, dir] of Object.entries(axes)) {
    for (const n of [3, 5, 10]) {
      items.push({
        label: tf('obj.arrayItem', name, n),
        action: () => duplicateObjectUI(id, { count: n, offset: dir.map(v => v * 2) }),
      });
    }
  }
  showContextMenu(x, y, items);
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
