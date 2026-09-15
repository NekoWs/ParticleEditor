// 交互：Blender 式操作。视口点选/框选、移动/旋转/缩放拖拽、绘制工具、剪贴板、
// 快捷键与绘制数量编辑。

import * as THREE from 'three';
import { t } from '../core/i18n.js';
import { hasTouch, addLongPress } from '../core/device.js';
import { state, getParticle, getFunction, getCamera, isDerivedParticle, RAD2DEG, DEG2RAD, nextGroupName, DEFAULT_CAMERA_ID } from '../core/constants.js';
import { shiftHeld } from './input-state.js';
import { camera, renderer, controls, raycaster, pointer, gizmoGroup, gizmoRotateGroup, gizmoRingSegs, gizmoRingSegDirs, gizmoViewRing, gizmoFaces, gizmoArrows, gizmoScaleHandles, gizmoScalePlanes, GIZMO_SCALE_PLANE_DEFS, AXIS_RING_COLORS, GIZMO_FACE_DEFS, RING_NORMALS, RING_SEGMENTS, RING_SEG_ARC, resetWorldAxisState, focalLengthPx, setMatColor } from '../scene/scene.js';
import { currentVisual, componentValueAt, rebuildPoints, setPreview, clearPreview, rotVectorAt, spinVectorAt, orbitCenterAt, trackValueAt, findTrackByPr, groupScaleAt, spinMatrix, mat3VecArray, applyLocalSpinRotation, applyLocalSpinRotationVec, applyLocalOrbitRotation, applyLocalOrbitRotationVec, eulerNearPrevDeg, ownerSpinSpace, ownerRotSpace } from '../core/animation.js';
import { screenToNdc, planePointAt, worldToUV, viewToWorld, snapValue, pickParticleAt, particleAt, projectToScreen, distToSegment, selectionCentroid, updateGizmo, updateGizmoFrame, pickPointInCloud } from './gizmo.js';
import { ARROW_HIT_LEN, AXIS_HIT_PX, RING_HIT_PX, RING_RADIUS, VIEW_RING_RADIUS, SCALE_PLANE_AXES } from '../core/gizmo-layout.js';
import { ownerCurrentCentroid, deleteGroup, createGroup } from '../ui/tree.js';
import { refreshFunctionPanel } from '../ui/panels.js';
import { refreshTimelineTree, syncSelectionClasses } from '../ui/timeline-tree.js';
import { editRotationVector, editScaleVector, editOwnerPosMove, editValueAtPlayheadInner, editParticles, addParticle, autoGroup, removeGroupAndTracks } from '../core/edit.js';
import { pushUndo, popUndo, restore, undoStack, undo, redo } from '../state/undo.js';
import { deleteFunctionObject } from '../core/generators.js';
import { texUndo, texRedo, texActive } from '../ui/texture-editor.js';
import { togglePlay, refreshCameraTabs } from '../main.js';
import { saveFile, openFile, newFile } from '../io/io.js';
import { nextCameraId, nextCameraName } from '../core/constants.js';
import { paletteNum } from '../core/palette.js';
import { createCameraAt, camOrientationQuaternion, cameraPoseAt } from '../core/cameras.js';
import { buildTextObject } from '../core/text-objects.js';
import { requestToggleEditMode, refreshModeBar } from '../ui/mode-bar.js';
import { setCreateTool } from '../ui/tool-list.js';
import { PRIMITIVES } from '../core/geometry-primitives.js';
import { onModeChanged, getMode, isEditableMode, selectPoint, togglePoint, deselectPoint, clearPointSelection, modeTarget, selectedPointList, selectPointRange, getElementMode, setElementMode, selectElement, selectElements, deselectElements, clearElementSelection, selectedVertList, selectedEdgeList, selectedFaceList, selectedElementCount } from '../core/modes.js';
import { editableMeshOfObject, setEditableMeshDirect, ensureEditableMesh } from '../core/edit-mesh-ops.js';
// 覆盖层：切割折线的预览线（interaction 本来就引 scene 层，静态 import 安全）
import { setKnifePreview, meshEditWorldTriangles } from '../scene/mesh-edit-overlay.js';
import { moveVertsByWorldDelta, scaleVerts, rotateVerts } from '../core/mesh-edit-math.js';
import { elementsInRect, isClickBox, normalizeRect, rayHitTriangles } from '../core/mesh-edit-select.js';
import { meshEdges, cloneMesh, extrudeFaces, insetFaces, bevelEdges, bevelVertices, loopCut, knifeByPolyline } from '../core/mesh.js';
import { meshEditTarget, meshEditWorldPositions } from '../scene/mesh-edit-overlay.js';
import { objectWorldPoints } from '../core/object-preview.js';
import { setPins } from '../core/point-pins.js';
import { sculptOffsets } from '../core/sculpt.js';
import { evalObject, invalidateObject } from '../core/object-eval.js';
import { snapHeld } from './input-state.js';
import { hudSpec, snapScale } from '../core/modal-hud.js';
import { showModalHud, updateModalHud, hideModalHud } from '../ui/modal-hud.js';
import { showAngleDial, updateAngleDial, hideAngleDial, updateAngleDialFrame } from '../scene/angle-dial.js';
import { baseFromGroundPoints, primitiveShapeKind, primitiveFromDrag, tidyBase, MIN_SIZE, growsByHeight, secondPhaseStart } from '../core/create-primitive.js';
// 交互式新建的线框预览（拖动期间物体的点云是隐藏的，屏幕上只有这几根线）
import { showCreatePreview, hideCreatePreview } from '../scene/create-preview.js';
import { getObject, listObjects } from '../core/objects.js';
import { objectWorldMatrix as worldMatrixOf } from '../scene/object-matrix.js';
import { invalidateObjectPreview } from '../scene/render.js';

export let drag = null;
export let modal = null;
export let boxSel = null;
export const lastMouse = { x: 0, y: 0 };

// 视口工具（§13.1.3）：与 ui/tool-list.js 的注册表一一对应。放在这里是因为交互分派
// 要按工具决定「拖 gizmo 的哪一件、拖空白处是否框选」——用一个常量而不是散落的
// `state.tool === 'x' || state.tool === 'y'`，新增工具时不会漏掉某一处分支。
export const VIEW_TOOLS = ['select', 'move', 'rotate', 'scale', 'transform'];

// 锁定到某摄像机时视角由关键帧驱动，编辑类交互与工具一律禁用。
export function cameraViewLocked() {
  return !!state.activeCamera && state.activeCamera !== DEFAULT_CAMERA_ID;
}

// —— 触屏手势协调 ——
// OrbitControls 在 renderer.domElement 上以 bubble 阶段监听 pointerdown，本模块的选择/绘制逻辑
// 也监听同一元素。为避免触屏上「编辑手势」与「OrbitControls 旋转」同时触发，这里在捕获阶段
// 预判：这次触控该由编辑器处理（点选/拖 gizmo/绘制）就先禁用 controls，再由 bubble 逻辑接管；
// 否则放行给 OrbitControls（单指旋转、双指平移缩放）。
const activeTouchIds = new Set();
const gatedTouchIds = new Set();

function touchGizmoHit(ev) {
  const derived = selectionHasDerived() && !state.selectedFunction;
  if (state.tool === 'move') {
    if (derived) return false;
    return !!(hitGizmoAxis(ev.clientX, ev.clientY) || hitGizmoFace(ev.clientX, ev.clientY));
  }
  if (state.tool === 'rotate') {
    if (derived) return false;
    const viewDist = viewRingDistance(ev.clientX, ev.clientY);
    const ring = ringHitInfo(ev.clientX, ev.clientY);
    return (viewDist < RING_HIT_PX && (!ring || viewDist <= ring.dist)) || !!(ring && ring.dist < RING_HIT_PX);
  }
  return false;
}

function shouldHandleTouch(ev) {
  if (['pencil', 'line', 'circle', 'rect', 'freehand', 'camera', 'text'].includes(state.tool)) return true;
  if (state.tool === 'select') return pickParticleAt(ev.clientX, ev.clientY) >= 0;
  if (state.tool === 'move' || state.tool === 'rotate') {
    if (touchGizmoHit(ev)) return true;
    return pickParticleAt(ev.clientX, ev.clientY) >= 0;
  }
  return false;
}

function releaseTouch(ev) {
  if (ev.pointerType !== 'touch') return;
  activeTouchIds.delete(ev.pointerId);
  gatedTouchIds.delete(ev.pointerId);
  if (activeTouchIds.size === 0 && !modal) controls.enabled = true;
}

export function currentSelected() { return state.particles.filter(p => state.selected.has(p.id)); }

export function selectedGroupName() {
  return state.selectedGroup && state.groups[state.selectedGroup] ? state.selectedGroup : null;
}

// 当前选中的 owner 键（'f:fxId' | 't:txtId' | 'g:名' | null），供 gizmo/面板统一处理
export function selectedOwnerId() {
  if (state.selectedFunction) return 'f:' + state.selectedFunction;
  if (state.selectedText) return 't:' + state.selectedText;
  const g = selectedGroupName();
  return g ? 'g:' + g : null;
}

// 仅当「只选中摄像机（无粒子/组/函数对象/文字选中）」时返回该摄像机；否则返回 null，
// 保证旋转 gizmo 在混合选择时优先服务粒子/组/函数对象/文字。
export function selectedCameraForRotate() {
  const cam = getCamera(state.selectedCamera);
  if (!cam) return null;
  if (state.selected.size > 0 || state.selectedFunction || state.selectedGroup || state.selectedText) return null;
  return cam;
}

// 当前旋转目标的自转空间（组/函数对象/文字有自转）。
export function currentSpinTarget() {
  const fxId = state.selectedFunction;
  if (fxId) {
    const fx = getFunction(fxId);
    if (fx) return { prefix: 'f:' + fxId, space: fx.spinSpace === 'local' ? 'local' : 'world' };
  }
  if (state.selectedText) {
    const tx = state.texts.find(x => x.id === state.selectedText);
    if (tx) return { prefix: 't:' + tx.id, space: tx.spinSpace === 'world' ? 'world' : 'local' };
  }
  const gname = selectedGroupName();
  if (gname) return { prefix: 'g:' + gname, space: (state.groupSpinSpace && state.groupSpinSpace[gname] === 'world') ? 'world' : 'local' };
  return null;
}

export function currentSpinSpace() {
  const t = currentSpinTarget();
  return t ? t.space : 'world';
}

// 当前旋转目标的公转空间（仅组/函数对象/文字有公转）。
export function currentRotTarget() {
  const fxId = state.selectedFunction;
  if (fxId) {
    const fx = getFunction(fxId);
    if (fx) return { prefix: 'f:' + fxId, space: fx.rotSpace === 'local' ? 'local' : 'world' };
  }
  if (state.selectedText) {
    const tx = state.texts.find(x => x.id === state.selectedText);
    if (tx) return { prefix: 't:' + tx.id, space: tx.rotSpace === 'world' ? 'world' : 'local' };
  }
  const gname = selectedGroupName();
  if (gname) return { prefix: 'g:' + gname, space: (state.groupRotSpace && state.groupRotSpace[gname] === 'world') ? 'world' : 'local' };
  return null;
}

export function currentRotSpace() {
  const t = currentRotTarget();
  return t ? t.space : 'world';
}

// 当前是否有任何选中（粒子 / 组 / 函数对象 / 文字）
export function hasSelection() {
  return state.selected.size > 0 || state.selectedGroup != null || state.selectedFunction != null || state.selectedText != null;
}

// 当前选中成员的粒子 id 数组（组/函数对象/文字展开为其成员，否则为已选粒子）
export function selectedMemberIds() {
  if (state.selectedFunction) return state.particles.filter(p => p.fx === state.selectedFunction).map(p => p.id);
  if (state.selectedText) {
    const tx = state.texts.find(x => x.id === state.selectedText);
    const ids = [];
    if (tx) for (const c of tx.chars || []) for (const id of c.particles || []) ids.push(id);
    return ids;
  }
  const g = selectedGroupName();
  if (g) return state.groups[g] || [];
  return [...state.selected];
}

// 当前选中是否包含派生粒子（基础属性只读）
export function selectionHasDerived() {
  for (const id of state.selected) { const p = getParticle(id); if (isDerivedParticle(p)) return true; }
  return false;
}

// 从当前选中的派生粒子中推断所属函数对象 id（多个派生粒子必须属于同一函数对象）
export function derivedFxIdFromSelection() {
  let fxId = null;
  for (const id of state.selected) {
    const p = getParticle(id);
    if (p && p.fx) {
      if (fxId && fxId !== p.fx) return null; // 分属不同函数对象，无法统一处理
      fxId = p.fx;
    }
  }
  return fxId;
}

// 粒子 id → 文字对象 id 索引（文字粒子归文字对象管理，视口点选/框选按对象处理）
function textOfParticleIndex() {
  const map = new Map();
  for (const tx of state.texts) {
    for (const c of tx.chars || []) for (const id of c.particles || []) map.set(id, tx.id);
  }
  return map;
}

// 选中整个文字对象（取消其他选择；调用方负责 rebuildPoints/界面同步）
export function selectTextObject(txtId) {
  state.selected.clear();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedCamera = null;
  state.selectedAudio = null;
  state.selectedText = txtId;
}

// 无组但选中了派生粒子时，把选择提升为所属函数对象；返回提升后的 fxId（不可提升返回 null）。
function promoteDerivedToFunction() {
  if (selectedGroupName() || !selectionHasDerived()) return null;
  const fxId = derivedFxIdFromSelection();
  if (!fxId || !getFunction(fxId)) return null;
  state.selectedFunction = fxId;
  state.selectedGroup = null;
  state.selectedCamera = null;
  state.selected.clear();
  return fxId;
}

// 变换入口共用：无选择或已提升为函数对象时返回 undefined（调用方中止）；
// 否则推进撤销并返回当前 owner 键（'g:组名' | 't:文字id'；无 owner 为 null）。
function beginSelectionTransform(recurse) {
  if (!hasSelection()) return undefined;
  if (promoteDerivedToFunction()) { recurse(); return undefined; }
  pushUndo();
  return selectedOwnerId();
}

// 变换入口共用：按 selectedMemberIds 快照每个粒子的指定值。
function snapshotSelection(getValue) {
  const origins = new Map();
  for (const id of selectedMemberIds()) {
    const p = getParticle(id);
    if (p) origins.set(id, getValue(p));
  }
  return origins;
}

// 罗德里格斯旋转：向量绕单位轴 axis 旋转 angle（弧度）。
export function rotateVector(v, axis, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  return [
    v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * dot * (1 - c),
    v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * dot * (1 - c),
    v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * dot * (1 - c),
  ];
}

export function enterGrab(clientX, clientY, axis, face) {
  // 仅选中摄像机：移动 gizmo 定位在摄像机当前位置，拖动写 pos 关键帧
  const cam = selectedCameraForRotate();
  if (cam && state.tool === 'move') {
    pushUndo();
    const T = Math.round(state.time);
    const pose = cameraPoseAt(cam.id, T);
    if (!pose) return;
    const c = pose.pos;
    modal = { type: 'camera-grab', camId: cam.id, startPos: c, centroid: c, axis: axis || null, axisKey: axis, face: face || null };
    setDragAxisHighlight();
    controls.enabled = false;
    return;
  }
  const fx = getFunction(state.selectedFunction);
  if (fx) {
    pushUndo();
    const startDelta = fxPosDeltaAt(fx.id, Math.round(state.time));
    const c = fxCurrentPos(fx.id, Math.round(state.time));
    modal = { type: 'fx-grab', fxId: fx.id, startDelta, centroid: c, axis: axis || null, axisKey: axis, face: face || null };
    setDragAxisHighlight();
    controls.enabled = false;
    return;
  }
  const gname = beginSelectionTransform(() => enterGrab(clientX, clientY, axis, face));
  if (gname === undefined) return;
  // 快照粒子当前的分量级 pos 值（base → set 覆盖 → op 增量，不含组/自转/公转变换）：
  // 拖动写回时直接覆盖该值，避免把变换后的视觉位置当基础值写导致变换二次叠加。
  const T = Math.round(state.time);
  const origins = snapshotSelection(p => ['x', 'y', 'z'].map(c => componentValueAt(p, 'pos', c, T)));
  const c = gname ? ownerCurrentCentroid(gname, 'pos') : selectionCentroid();
  modal = { type: 'grab', groupName: gname, startDelta: gname ? groupPosDeltaAt(gname, Math.round(state.time)) : null, origins, axis: axis || null, axisKey: axis, face: face || null, centroid: c };
  setDragAxisHighlight();
  controls.enabled = false;
}

/**
 * 进入粒子/组/函数对象的缩放模态。
 * `axisKey`/`faceKey`/`opts` 与 `enterObjectScale` 同义（见那里的注释）：
 * 从 gizmo 手柄发起时按探测方向算倍数，键盘 `S` 时沿用横向位移。
 */
export function enterScale(clientX, clientY, axisKey, faceKey, opts = {}) {
  const centroid = [gizmoGroup.position.x, gizmoGroup.position.y, gizmoGroup.position.z];
  const handle = !!opts.handle;
  const axes = faceKey ? (GIZMO_SCALE_PLANE_AXES[faceKey] || []) : (axisKey ? [axisKey] : []);
  const probe = (handle && axes.length) ? scaleProbe(centroid, axes, gizmoGroup.scale.x || 1) : null;
  let startProbe = 0;
  if (probe) {
    startProbe = probeValue(probe, clientX, clientY);
    if (Math.abs(startProbe) < MIN_SCALE_PROBE_PX) startProbe = (startProbe < 0 ? -1 : 1) * MIN_SCALE_PROBE_PX;
  }
  const common = { axisKey: axisKey || null, face: faceKey || null, axes, handle, probe, startProbe };
  const fx = getFunction(state.selectedFunction);
  if (fx) {
    pushUndo();
    modal = { type: 'fx-scale', fxId: fx.id, startScale: fxScaleValueAt(fx.id, Math.round(state.time)), startClient: { x: clientX, y: clientY }, ...common };
    controls.enabled = false;
    return;
  }
  const gname = beginSelectionTransform(() => enterScale(clientX, clientY, axisKey, faceKey, opts));
  if (gname === undefined) return;
  const origins = snapshotSelection(p => currentVisual(p).scale);
  modal = { type: 'scale', groupName: gname, origins, startScale: groupScaleAt(gname, Math.round(state.time)), startClient: { x: clientX, y: clientY }, ...common };
  controls.enabled = false;
}

export const AXIS_VECTORS = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
export const AXIS_INDEX = { X: 0, Y: 1, Z: 2 };

// —— 模态操作 HUD（§13.1.1）——
// 拖动期间每次 update* 都推一次读数，绘制交给 ui/modal-hud.js。
// 分工的理由：模态算子里已经有「camera/fx/group/粒子」四种分支，再混进绘制逻辑，
// 出问题时分不清是「拽错了」还是「画错了」。

/** 模态类型 → HUD 类型。四类模态的命名都以 move/scale/rotate 收尾，按名判即可 */
export function hudKindOf(type) {
  if (!type) return null;
  if (type === 'primitive-create') return 'size';   // 交互式新建：读数是尺寸
  // 算子参数模态：挤出的读数是世界位移（'move'），环切是 0..1 的比例（'ratio'，显示成百分比）
  if (type === 'mesh-op') return 'move';
  if (type === 'mesh-knife') return 'move';   // 切割折线：读数位置显示引导句（点数）
  if (type === 'mesh-loopcut') return 'ratio';
  if (type.includes('rotate')) return 'rotate';
  if (type.includes('scale')) return 'scale';
  if (type.includes('grab')) return 'move';
  return null;
}

/** 轴向约束的标签：轴名字母，面移动器给面名（'YZ' 等）。
 *  只认 `axisKey`，**不能**回退到 `m.axis`——那是单位向量，写成读数会变成
 *  「绕 0.577,0.577,0.577 轴旋转」（走查抓到过）。没有约束就不显示轴向。 */
function modalAxisLabel(m) {
  return m.axisKey || m.face || null;
}

/**
 * 枢轴在**客户端坐标**下的位置（HUD 是 fixed 定位，所以用 client 坐标最稳，
 * 拼图模式把 #viewport 搬进浮窗时也不用改）。投影落在视锥外就退回鼠标位置——
 * 枢轴在相机背后时 HUD 不能跑到屏幕角落去。
 */
function pivotClientPoint(centroid) {
  if (centroid) {
    const p = projectToScreen(centroid[0], centroid[1], centroid[2]);
    if (p.z >= -1 && p.z <= 1) {
      const rect = renderer.domElement.getBoundingClientRect();
      return { x: rect.left + p.x, y: rect.top + p.y };
    }
  }
  return { x: lastMouse.x, y: lastMouse.y };
}

/**
 * 推一次 HUD。`value` 的含义按类型分：移动 = 世界位移（有轴约束时取该轴分量）、
 * 旋转 = 度数、缩放 = 倍数。
 * 返回 `hudSpec` 结果，让调用方**用吸附后的值去写数据**——读数与实际写入必须是同一个数，
 * 否则 HUD 会「说 4 却挪了 3.7」，比不显示更糟。
 */
export function pushModalHud(kind, value, m) {
  const mm = m || modal || {};
  const spec = hudSpec(kind, {
    value,
    // 键盘输入的值是精确值，不吸附（吸附只作用于鼠标拖动）
    typed: mm.__typed == null ? null : mm.__typed,
    mods: { ctrl: snapHeld(), shift: shiftHeld },
    axis: modalAxisLabel(mm),
    // 引导句：`m.__hint` 有值时读数位置显示「该做什么」（进场那一刻还没有数值可报）
    hint: mm.__hint || null,
    // 算子模态（挤出/内插面/倒角/环切）用它报自己的名字与单位，见 hudSpec 的注释
    textKey: mm.__hudTextKey || null,
    textArgs: mm.__hudTextArgs || null,
    unitKey: mm.__hudUnitKey,
  });
  updateModalHud(pivotClientPoint(mm.centroid), spec);
  // 旋转的盘在**场景里**（旋转轴所在的那个平面），不在屏幕上：
  // 朝向取算角度用的同一套基（u/v/轴），所以指针指的方向就是物体真正转到的方向。
  if (kind === 'rotate') {
    const axis = mm.axis || mm.lookAxis;
    showAngleDial(mm.centroid, axis, mm.u, mm.v, mm.startAngle == null ? 0 : mm.startAngle * RAD2DEG);
    updateAngleDial(spec.value);
  } else {
    hideAngleDial();
  }
  return spec;
}

/** 归一化三分量；长度过小时返回 null（没有可用方向） */
function norm3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-6)) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * 模态中直接输入数值（Blender 的 `R` `4` `5` `回车`）。
 *
 * 语义：
 *   - 第一个数字键进入输入态；此后**鼠标不再改变数值**（否则手一抖就把刚输的数冲掉）；
 *   - 移动类没有轴约束时，输入数字会自动约束到 X 轴（Blender 也自动挑一个轴，
 *     因为「移动 3」必须有方向）；方向在进入输入态时从当前拖动方向取，取不到就退到约束轴；
 *   - `Backspace` 删字符，删空回到鼠标控制；`回车` 应用并结束；`Esc` 取消整次操作。
 */
export function handleModalNumericKey(ev) {
  if (modal && modal.type === 'mesh-knife') return;   // 折线取点用左键，数字键在这里没有意义
  const m = modal;
  if (!m) return;
  const kind = hudKindOf(m.type);
  if (!kind) return;
  const k = ev.key;
  ev.preventDefault();
  if (k === 'Backspace') {
    if (m.__typed == null) return;
    const s = String(m.__typed).slice(0, -1);
    if (s === '' || s === '-') { m.__typed = null; m.__dir = null; }
    else m.__typed = s;
    applyTypedModalValue();
    return;
  }
  if (m.__typed == null) {
    m.__dir = (m.__lastDelta && norm3(m.__lastDelta)) || (m.axis ? AXIS_VECTORS[m.axis] : [1, 0, 0]);
    // 移动必须有方向：没约束轴时自动约束到 X（并同步 HUD 的轴向标签）
    if (kind === 'move' && !m.axis) { m.axis = 'X'; m.axisKey = 'X'; }
    m.__typed = '';
  }
  const ch = k === ',' ? '.' : k;
  const next = String(m.__typed) + ch;
  if (next !== '-' && !Number.isFinite(Number(next))) return; // 拒绝第二个小数点等
  m.__typed = next;
  applyTypedModalValue();
}

/** 把当前输入态的值写进数据（走对应的 update*，它们会读 `m.__typed`） */
export function applyTypedModalValue() {
  if (modal && modal.type === 'mesh-knife') return;   // 同上：别落到别的分支去
  const m = modal;
  if (!m) return;
  const kind = hudKindOf(m.type);
  if (m.__typed == null || !Number.isFinite(Number(m.__typed))) {
    // 输入态被清掉（只输了一个负号/空串）：只刷新 HUD，不动数据
    pushModalHud(kind, 0, m);
    return;
  }
  // 算子参数模态：数字就是参数本身（挤出/内插/倒角 = 世界位移；环切 = 百分比）
  if (m.type === 'mesh-op') { m.param = Number(m.__typed); applyMeshOpModal(); return; }
  if (m.type === 'mesh-loopcut') {
    m.t = Math.min(0.98, Math.max(0.02, Number(m.__typed) / 100));
    applyMeshLoopCutModal();
    return;
  }
  // 交互式新建：输入的数字作用于**当前这一相**（底面 → 宽/半径；高度相 → 高度）
  if (kind === 'size') {
    const v = Number(m.__typed);
    if (m.phase === 'base') {
      const half = v / 2;
      m.base = tidyBase({ cx: 0, cz: 0, width: v, depth: v, radius: half }, 1);
      m.base = { ...m.base, width: v, depth: v, radius: half };
      writePrimitive(m, m.base, m.height);
    } else {
      m.height = Math.max(0.02, v);
      writePrimitive(m, m.base, m.height);
    }
    pushModalHud('size', v, m);
    return;
  }
  if (kind === 'move') {
    if (m.type === 'obj-grab') updateObjectGrab(lastMouse.x, lastMouse.y);
    else if (m.type === 'pt-grab') updatePointGrab(lastMouse.x, lastMouse.y);
    else if (m.type === 'mesh-grab') updateMeshGrab(lastMouse.x, lastMouse.y);
    else updateGrab(lastMouse.x, lastMouse.y);
  } else if (kind === 'scale') {
    if (m.type === 'obj-scale') updateObjectScale(lastMouse.x);
    else if (m.type === 'pt-scale') updatePointScale(lastMouse.x);
    else if (m.type === 'mesh-scale') updateMeshScale(lastMouse.x, lastMouse.y);
    else updateScale(lastMouse.x);
  } else if (m.type === 'mesh-rotate') {
    updateMeshRotate(lastMouse.x, lastMouse.y);
  } else if (m.type === 'obj-rotate') {
    updateObjectRotate(lastMouse.x, lastMouse.y);
  } else if (m.type === 'pt-rotate') {
    updatePointRotate(lastMouse.x, lastMouse.y);
  } else if (m.type === 'view-rotate' || m.type === 'group-view-rotate' || m.type === 'fx-view-rotate' || m.type === 'camera-view-rotate') {
    updateViewRotate(lastMouse.x, lastMouse.y);
  } else {
    updateRotate(lastMouse.x, lastMouse.y);
  }
}

/** 输入态下移动类要用的位移：方向取自进入输入态时的拖动方向 */
function typedMoveDelta(m, value) {
  const dir = m.__dir || (m.axis ? AXIS_VECTORS[m.axis] : [1, 0, 0]);
  return [dir[0] * value, dir[1] * value, dir[2] * value];
}

// —— 编辑模式：控制点的 G/R/S（§7.1） ——
//
// 粒子是求值产物，没有可以就地改的坐标数组，所以「挪一个控制点」必须写进物体的
// **稀疏钉子表**（`core/point-pins.js`：只存被改过的序号）。这一层负责把鼠标动作
// 翻成「每个被选中的点应该在哪」，然后写 `obj.pins`。
//
// 两个空间要分清：
//   - 鼠标给出的位移是**世界空间**的（视图平面）；
//   - 钉子表存的是**物体局部空间**的坐标（与求值产物同一坐标系）。
// 所以要先算出物体的世界矩阵、把世界位移反变换回局部（`worldDeltaToLocal`）。
// 不做这一步时，一个被旋转/缩放过的物体上的拖动方向会完全不对（转 90° 后左右拖变成上下拖）。

/** 物体（含全部祖先）的世界矩阵。实现在 `scene/object-matrix.js`——
 *  选中描边也要用同一份口径，留两份手写实现迟早分岔。 */
const objectWorldMatrix = worldMatrixOf;

/** 世界位移 → 物体局部位移（用矩阵求逆；只对方向有效，不含平移） */
function worldDeltaToLocal(obj, worldDelta) {
  const inv = objectWorldMatrix(obj).invert();
  const zero = new THREE.Vector3(0, 0, 0).applyMatrix4(inv);
  const d = new THREE.Vector3(worldDelta[0], worldDelta[1], worldDelta[2]).applyMatrix4(inv);
  return d.sub(zero);
}

/** 世界方向 → 物体局部方向（旋转轴用） */
function worldDirToLocal(obj, worldDir) {
  const inv = objectWorldMatrix(obj).invert();
  const m3 = new THREE.Matrix3().setFromMatrix4(inv);
  return new THREE.Vector3(worldDir[0], worldDir[1], worldDir[2]).applyMatrix3(m3).normalize();
}

/** 编辑目标 + 选中的控制点（局部坐标）。返回 null 表示「现在不能改」 */
function pointEditContext() {
  const obj = modeTarget();
  if (!obj) return null;
  const ids = selectedPointList();
  if (!ids.length) return null;
  const ev = evalObject(obj);
  if (!ev || !ev.sample || !ev.sample.count) return null;
  const src = ev.sample.positions;
  const count = ev.sample.count;
  // 只保留落在点数范围内的（改采样密度后旧选择可能越界）
  const idx = ids.filter(i => i >= 0 && i < count);
  if (!idx.length) return null;
  const pts = idx.map(i => [src[i * 3], src[i * 3 + 1], src[i * 3 + 2]]);
  const centroid = [0, 0, 0];
  for (const p of pts) { centroid[0] += p[0]; centroid[1] += p[1]; centroid[2] += p[2]; }
  centroid[0] /= pts.length; centroid[1] /= pts.length; centroid[2] /= pts.length;
  return { obj, idx, pts, centroid, count };
}

/** 把一批新位置写进钉子表（只写被改过的序号） */
function writePointPins(obj, entries) {
  obj.pins = setPins(obj.pins, entries);
  invalidateObject(obj.id);
  invalidateObjectPreview();
  rebuildPoints();
}

// —— 雕刻笔刷（§7.1，Phase 3）——
//
// 与 G/R/S 的分工：那两个作用在**选中的**控制点上（先框选、再变换），笔刷按**屏幕半径**
// 直接选点——想推一片就直接推，不必先选。数据产物一样是钉子表（D2：粒子是求值产物，
// 没有可以就地改的坐标数组）。
//
// 手感上的三条决定：
//   · 半径用**像素**存（`state.brush.radiusPx`），换算成世界半径时按「刷心到相机的距离」
//     折算——这样拉远拉近时笔刷在**屏幕上**大小不变，符合直觉。
//   · 一笔 = 一次撤销（`pointerdown` 时 pushUndo）。笔刷是连续动作，若每个 move 都进撤销栈，
//     一次涂抹会塞进上百步，Ctrl+Z 就成了逐帧回退。
//   · 位移取「两次 move 之间指针在视平面上的位移」——**拖多少推多少**，单击不推
//     （零位移不该改任何点，否则误点一下就留下痕迹）。
let sculptStroke = null;

/** 屏幕像素半径 → 世界半径（在指定世界点的深度上） */
function pxToWorldRadius(worldPoint, px) {
  const dist = camera.position.distanceTo(new THREE.Vector3(worldPoint[0], worldPoint[1], worldPoint[2]));
  const h = renderer.domElement.clientHeight || 1;
  const worldPerPx = (2 * Math.tan((camera.fov * Math.PI) / 360) * dist) / h;
  return Math.max(1e-6, px * worldPerPx);
}

/** 世界点 → 物体局部点（含平移，和 worldDeltaToLocal 同源） */
function worldPointToLocal(obj, worldPoint) {
  const inv = objectWorldMatrix(obj).invert();
  const v = new THREE.Vector3(worldPoint[0], worldPoint[1], worldPoint[2]).applyMatrix4(inv);
  return [v.x, v.y, v.z];
}

/** 点云的世界重心（刷心落在它所在的视平面上，笔刷才不会因为点云厚度而偏） */
function sampleWorldCentroid(obj, sample) {
  let cx = 0, cy = 0, cz = 0;
  const n = Math.max(1, sample.count);
  for (let i = 0; i < sample.count; i++) {
    cx += sample.positions[i * 3];
    cy += sample.positions[i * 3 + 1];
    cz += sample.positions[i * 3 + 2];
  }
  const m = objectWorldMatrix(obj);
  const v = new THREE.Vector3(cx / n, cy / n, cz / n).applyMatrix4(m);
  return [v.x, v.y, v.z];
}

/** 一次笔刷推动：在当前点云上推一把（当前点云已含此前的钉子，所以拖动是连续的） */
function applySculptAt(clientX, clientY, from) {
  const s = sculptStroke;
  if (!s) return 0;
  const obj = getObject(s.objId);
  if (!obj) return 0;
  const ev = evalObject(obj);
  if (!ev || !ev.sample || !ev.sample.count) return 0;
  const center = sampleWorldCentroid(obj, ev.sample);
  const p = rayOnViewPlane(clientX, clientY, { x: center[0], y: center[1], z: center[2] });
  if (!p) return 0;
  const brush = state.brush || {};
  const radius = pxToWorldRadius([p.x, p.y, p.z], brush.radiusPx == null ? 56 : brush.radiusPx);
  let worldDelta = [0, 0, 0];
  if (from) {
    const q = rayOnViewPlane(from[0], from[1], { x: center[0], y: center[1], z: center[2] });
    if (q) worldDelta = [p.x - q.x, p.y - q.y, p.z - q.z];
  }
  if (!worldDelta[0] && !worldDelta[1] && !worldDelta[2]) return 0;   // 单击不推
  const localDelta = worldDeltaToLocal(obj, worldDelta);
  const localCenter = worldPointToLocal(obj, [p.x, p.y, p.z]);
  const res = sculptOffsets(ev.sample.positions, ev.sample.count, {
    center: localCenter,
    radius,
    delta: [localDelta.x, localDelta.y, localDelta.z],
    strength: brush.strength == null ? 0.5 : brush.strength,
    invert: shiftHeld,
  });
  if (!res.hit) return 0;
  writePointPins(obj, res.entries);
  return res.hit;
}

/** 开始一笔（返回 false 表示当前不能雕刻：不在编辑模式/没有编辑目标） */
export function beginSculptStroke(clientX, clientY) {
  const obj = modeTarget();
  if (!obj) return false;
  const ev = evalObject(obj);
  if (!ev || !ev.sample || !ev.sample.count) return false;
  pushUndo();                          // 一笔 = 一步撤销
  sculptStroke = { objId: obj.id, last: [clientX, clientY], hit: 0 };
  return true;
}

export function updateSculptStroke(clientX, clientY) {
  if (!sculptStroke) return false;
  sculptStroke.hit += applySculptAt(clientX, clientY, sculptStroke.last);
  sculptStroke.last = [clientX, clientY];
  return true;
}

export function endSculptStroke() {
  const s = sculptStroke;
  sculptStroke = null;
  return s ? s.hit : 0;
}

export function sculptStrokeActive() { return !!sculptStroke; }

export function enterPointGrab(clientX, clientY, axisKey) {
  const ctx = pointEditContext();
  if (!ctx) return false;
  pushUndo();
  const worldPts = objectWorldPoints(ctx.obj, { timeMs: state.time });
  const centroidWorld = objectWorldPoints(ctx.obj, { timeMs: state.time });
  // 枢轴用选中点的**世界**重心：视图平面与拖动基准都按它算
  let cw = [0, 0, 0];
  for (const i of ctx.idx) {
    cw[0] += worldPts.positions[i * 3];
    cw[1] += worldPts.positions[i * 3 + 1];
    cw[2] += worldPts.positions[i * 3 + 2];
  }
  cw = cw.map(v => v / ctx.idx.length);
  void centroidWorld;
  modal = {
    type: 'pt-grab', objId: ctx.obj.id, startPins: ctx.obj.pins, idx: ctx.idx, pts: ctx.pts,
    centroidLocal: ctx.centroid, centroid: cw,
    axis: axisKey || null, axisKey: axisKey || null, axisWorld: axisKey ? AXIS_VECTORS[axisKey] : null,
    startPoint: null,
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

export function enterPointRotate(clientX, clientY, axisKey) {
  const ctx = pointEditContext();
  if (!ctx) return false;
  pushUndo();
  const worldPts = objectWorldPoints(ctx.obj, { timeMs: state.time });
  let cw = [0, 0, 0];
  for (const i of ctx.idx) {
    cw[0] += worldPts.positions[i * 3];
    cw[1] += worldPts.positions[i * 3 + 1];
    cw[2] += worldPts.positions[i * 3 + 2];
  }
  cw = cw.map(v => v / ctx.idx.length);
  // 不给轴就绕视线轴（与物体旋转一致）
  const axisWorld = axisKey ? AXIS_VECTORS[axisKey] : viewAxisOf(cw);
  modal = {
    type: 'pt-rotate', objId: ctx.obj.id, startPins: ctx.obj.pins, idx: ctx.idx, pts: ctx.pts,
    centroidLocal: ctx.centroid, centroid: cw,
    axis: axisWorld, axisKey: axisKey || null,
    angle: 0, lastAngle: screenAngleAt(clientX, clientY, cw),
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

/**
 * 进入控制点缩放模态。`axisKey`/`faceKey`/`opts` 与 `enterObjectScale` 同义。
 * 轴约束作用在**世界**空间（gizmo 的轴是世界轴），写回时再变换到局部（见 updatePointScale）。
 */
export function enterPointScale(clientX, clientY, axisKey, faceKey, opts = {}) {
  const ctx = pointEditContext();
  if (!ctx) return false;
  pushUndo();
  const worldPts = objectWorldPoints(ctx.obj, { timeMs: state.time });
  let cw = [0, 0, 0];
  for (const i of ctx.idx) {
    cw[0] += worldPts.positions[i * 3];
    cw[1] += worldPts.positions[i * 3 + 1];
    cw[2] += worldPts.positions[i * 3 + 2];
  }
  cw = cw.map(v => v / ctx.idx.length);
  const handle = !!opts.handle;
  const axes = faceKey ? (GIZMO_SCALE_PLANE_AXES[faceKey] || []) : (axisKey ? [axisKey] : []);
  const probe = (handle && axes.length) ? scaleProbe(cw, axes, gizmoGroup.scale.x || 1) : null;
  let startProbe = 0;
  if (probe) {
    startProbe = probeValue(probe, clientX, clientY);
    if (Math.abs(startProbe) < MIN_SCALE_PROBE_PX) startProbe = (startProbe < 0 ? -1 : 1) * MIN_SCALE_PROBE_PX;
  }
  modal = {
    type: 'pt-scale', objId: ctx.obj.id, startPins: ctx.obj.pins, idx: ctx.idx, pts: ctx.pts,
    centroidLocal: ctx.centroid, centroid: cw, factor: 1, startClient: { x: clientX, y: clientY },
    axisKey: axisKey || null, face: faceKey || null, axes, handle, probe, startProbe,
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

export function updatePointGrab(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'pt-grab') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  const p = rayOnViewPlane(clientX, clientY, m.centroid);
  if (!p) return;
  if (!m.startPoint) { m.startPoint = { x: p.x, y: p.y, z: p.z }; return; }
  let world = [p.x - m.startPoint.x, p.y - m.startPoint.y, p.z - m.startPoint.z];
  if (m.axisWorld) {
    const a = m.axisWorld;
    const d = world[0] * a[0] + world[1] * a[1] + world[2] * a[2];
    world = [a[0] * d, a[1] * d, a[2] * d];
  }
  const shown = m.axisWorld
    ? world[0] * m.axisWorld[0] + world[1] * m.axisWorld[1] + world[2] * m.axisWorld[2]
    : Math.hypot(world[0], world[1], world[2]);
  const spec = pushModalHud('move', shown, m);
  const k = spec.snapped && shown !== 0 ? spec.value / shown : 1;
  const local = worldDeltaToLocal(obj, [world[0] * k, world[1] * k, world[2] * k]);
  writePointPins(obj, m.idx.map((i, j) => [i, [
    m.pts[j][0] + local.x, m.pts[j][1] + local.y, m.pts[j][2] + local.z,
  ]]));
}

export function updatePointRotate(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'pt-rotate') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  let rawDeg;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    rawDeg = Number(m.__typed);
  } else {
    const cur = screenAngleAt(clientX, clientY, m.centroid);
    let delta = cur - m.lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    else if (delta < -Math.PI) delta += Math.PI * 2;
    m.lastAngle = cur;
    m.angle += delta;
    rawDeg = -m.angle * RAD2DEG;   // 与物体旋转同一个方向约定（顺时针拖 → 顺时针转）
  }
  const spec = pushModalHud('rotate', rawDeg, m);
  const axisLocal = worldDirToLocal(obj, m.axis);
  const q = new THREE.Quaternion().setFromAxisAngle(axisLocal, spec.value * DEG2RAD);
  const c = new THREE.Vector3(m.centroidLocal[0], m.centroidLocal[1], m.centroidLocal[2]);
  writePointPins(obj, m.idx.map((i, j) => {
    const v = new THREE.Vector3(m.pts[j][0], m.pts[j][1], m.pts[j][2]).sub(c).applyQuaternion(q).add(c);
    return [i, [v.x, v.y, v.z]];
  }));
}

export function updatePointScale(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'pt-scale') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  let factor;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    factor = Number(m.__typed);
  } else if (m.handle && m.probe) {
    factor = probeValue(m.probe, clientX, clientY) / m.startProbe;
    if (!Number.isFinite(factor) || factor <= 0) factor = 0.01;
    factor = Math.max(0.01, factor);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  } else {
    factor = Math.max(0.02, 1 + (clientX - m.startClient.x) * 0.01);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  }
  m.factor = factor;
  pushModalHud('scale', factor, m);
  const c = m.centroidLocal;
  if (m.axes && m.axes.length) {
    // 轴约束：缩放做在**世界**空间（gizmo 的轴是世界轴），钉子表存局部坐标，所以
    // 局部点 → 世界 → 按轴缩放 → 局部。直接在局部空间按轴缩放的话，
    // 物体转过之后「沿 X 缩」会缩到物体的斜向上去。
    const M = objectWorldMatrix(obj);
    const Inv = M.clone().invert();
    const k = scaleAxesFrom(m, factor);
    const cW = new THREE.Vector3(m.centroid[0], m.centroid[1], m.centroid[2]);
    writePointPins(obj, m.idx.map((i, j) => {
      const w = new THREE.Vector3(m.pts[j][0], m.pts[j][1], m.pts[j][2]).applyMatrix4(M);
      const d = w.sub(cW);
      const scaled = new THREE.Vector3(cW.x + d.x * k[0], cW.y + d.y * k[1], cW.z + d.z * k[2]);
      const loc = scaled.applyMatrix4(Inv);
      return [i, [loc.x, loc.y, loc.z]];
    }));
    return;
  }
  writePointPins(obj, m.idx.map((i, j) => [i, [
    c[0] + (m.pts[j][0] - c[0]) * factor,
    c[1] + (m.pts[j][1] - c[1]) * factor,
    c[2] + (m.pts[j][2] - c[2]) * factor,
  ]]));
}

// —— 编辑模式：**网格元素**的点选与 G/R/S（§7.1.3.3）——
//
// 与上面那套「点云控制点」（`pt-*`，写 `obj.pins`）并列，但作用对象是 `obj.editMesh` 的
// **顶点/边/面**。两者是两套下标（见 modes.js 的注释），所以入口先判「有没有可编辑网格」：
// 有就整块走网格这条线（连点选也是），没有才回落到点云控制点。

/** 当前选择涉及哪些顶点（顶点模式直接给；边模式取两端；面模式取面的所有顶点） */
function affectedMeshVerts(m, sel) {
  const out = new Set();
  if (sel.mode === 'face') {
    for (const fi of sel.faces) { const f = m.faces[fi]; if (f) for (const v of f) out.add(v); }
  } else if (sel.mode === 'edge') {
    for (const k of sel.edges) { const [a, b] = k.split(':').map(Number); out.add(a); out.add(b); }
  } else {
    for (const v of sel.verts) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** 当前元素选择（读 modes.js 的三套集合） */
function currentMeshSelection() {
  return { mode: getElementMode(), verts: selectedVertList(), edges: selectedEdgeList(), faces: selectedFaceList() };
}

/** 编辑目标 + 网格 + 选中元素涉及的顶点（拿不到就返回 null） */
function meshEditContext() {
  const obj = meshEditTarget();
  if (!obj) return null;
  const m = editableMeshOfObject(obj);
  if (!m) return null;
  const idx = affectedMeshVerts(m, currentMeshSelection());
  if (!idx.length) return null;
  const pts = idx.map((i) => [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]]);
  const c = [0, 0, 0];
  for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  return { obj, mesh: m, idx, pts, centroid: c.map(v => v / pts.length) };
}

/** 选中元素在世界空间的枢轴（gizmo 与角度盘都落在这里） */
function meshSelectionWorldCentroid(ctx) {
  const w = meshEditWorldPositions(ctx.obj);
  if (!w) return [0, 0, 0];
  const c = [0, 0, 0];
  for (const i of ctx.idx) { c[0] += w[i * 3]; c[1] += w[i * 3 + 1]; c[2] += w[i * 3 + 2]; }
  return c.map(v => v / ctx.idx.length);
}

/**
 * 编辑模式的左键：按当前元素模式拾取最近的元素。
 * 顶点 = 屏幕最近的投影点；边 = 点到线段的屏幕距离；面 = 屏幕落在多边形内（取最近的一个）。
 * 都没命中就清空选择（Shift 保留）。
 */
export function pickMeshElement(clientX, clientY, maxPx = 10) {
  const obj = meshEditTarget();
  if (!obj) return null;
  const m = editableMeshOfObject(obj);
  const world = meshEditWorldPositions(obj);
  if (!m || !world) return null;
  const mode = getElementMode();
  const rect = renderer.domElement.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  const proj = (i) => projectToScreen(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]);

  // —— 遮挡判定（用户要求：Blender 会根据物体遮挡决定选中的顶点）——
  //
  // 射线打到的**第一个网格表面**就是「看得见的那层」：比它更远的顶点都在背面，
  // 屏幕投影再近也不该被选中（否则点一下会把背面的点也选上）。
  // 这里只算一次（每次拾取一次），代价可以忽略；打不到表面（点在物体外）就退化成「都可见」。
  const camPos = camera.position;
  const ray = screenRay(clientX, clientY);
  const surf = rayHitTriangles(meshEditWorldTriangles(obj), ray.origin, ray.dir);
  const distToCam = (i) => Math.hypot(world[i * 3] - camPos.x, world[i * 3 + 1] - camPos.y, world[i * 3 + 2] - camPos.z);
  // 容差按**屏幕尺度**给：拾取允许 10px 的偏差，那么「比表面远一两个像素」的顶点要算可见，
  // 否则在斜视角下点角上的顶点会因为命中点落在相邻面上而被误判成被遮挡（0.25×网格尺度约合十几像素）。
  const occEps = Math.max(0.02, meshScaleHintOf(m) * 0.25);
  const occluded = (i) => !!surf && distToCam(i) > surf.distance + occEps;

  if (mode === 'vertex') {
    let best = null, bestD = maxPx;
    for (let i = 0; i < world.length / 3; i++) {
      const p = proj(i);
      if (p.z < -1 || p.z > 1) continue;         // 相机背后/裁剪面外
      if (occluded(i)) continue;                 // 被表面挡住的背面顶点：不选（见上面的注释）
      const d = Math.hypot(px - p.x, py - p.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best == null ? null : { mode, id: best };
  }

  if (mode === 'edge') {
    let best = null, bestD = maxPx;
    for (const e of meshEdges(m)) {
      const a = proj(e.a), b = proj(e.b);
      if (a.z < -1 || a.z > 1 || b.z < -1 || b.z > 1) continue;
      if (occluded(e.a) && occluded(e.b)) continue;   // 两端都在背面：这条边看不见
      const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
      if (d < bestD) { bestD = d; best = e.key; }
    }
    return best == null ? null : { mode, id: best };
  }

  // 面：屏幕坐标下做点在多边形内判定；多个命中时取平均深度最小（最靠前）的那个。
  // 背面（被表面挡住）的面直接跳过——否则点正面会把背面的面选上，与顶点同一条规则。
  let best = null, bestDepth = Infinity;
  m.faces.forEach((f, fi) => {
    const poly = f.map((v) => proj(v));
    if (poly.some((p) => p.z < -1 || p.z > 1)) return;
    if (!pointInPolygon(px, py, poly)) return;
    if (f.every((v) => occluded(v))) return;
    const depth = poly.reduce((s, p) => s + p.z, 0) / poly.length;
    if (depth < bestDepth) { bestDepth = depth; best = fi; }
  });
  return best == null ? null : { mode, id: best };
}

/** 点是否在屏幕空间多边形内（射线法） */
function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi)) inside = !inside;
  }
  return inside;
}

/** 编辑模式的点击处理：先按元素拾取（有可编辑网格时），否则回落控制点点选。
 *  （网格元素的点选与框选共用同一次按下，实现在 pointerdown 的编辑模式分支里：
 *   命中元素就立即选中，空白则开始框选——见 `applyBoxSelection`。） */

/** 进入网格元素移动模态（`G` 或拖 gizmo）。一次拖动 = 一步撤销。 */
export function enterMeshGrab(clientX, clientY, axisKey) {
  const ctx = meshEditContext();
  if (!ctx) return false;
  pushUndo();
  const cw = meshSelectionWorldCentroid(ctx);
  // **按下点即锚点**：锚点必须在这里定，不能等第一次 pointermove。
  // 等第一次移动才锚 → 那一次移动被吞掉，用户拖了「没反应」，第二下才动
  // （第 62 轮实测：合成事件只发一次 pointermove 时顶点纹丝不动）。
  // 这也与 Blender 一致：`G` 按下那一刻就是起点。
  const anchor = rayOnViewPlane(clientX, clientY, cw);
  modal = {
    type: 'mesh-grab', objId: ctx.obj.id, idx: ctx.idx, pts: ctx.pts, mesh: ctx.mesh,
    centroid: cw, axis: axisKey || null, axisKey: axisKey || null,
    axisWorld: axisKey ? AXIS_VECTORS[axisKey] : null,
    startPoint: anchor ? { x: anchor.x, y: anchor.y, z: anchor.z } : null,
    __lastWorld: null,
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

/** 进入网格元素缩放模态（`S` 或拖缩放手柄） */
export function enterMeshScale(clientX, clientY, axisKey) {
  const ctx = meshEditContext();
  if (!ctx) return false;
  pushUndo();
  const cw = meshSelectionWorldCentroid(ctx);
  modal = {
    type: 'mesh-scale', objId: ctx.obj.id, idx: ctx.idx, pts: ctx.pts, mesh: ctx.mesh,
    centroid: cw, axisKey: axisKey || null, face: null,
    axes: axisKey ? [axisKey] : [], handle: false, factor: 1, startClient: { x: clientX, y: clientY },
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

/** 进入网格元素旋转模态（`R` 或拖旋转环） */
export function enterMeshRotate(clientX, clientY, axisKey) {
  const ctx = meshEditContext();
  if (!ctx) return false;
  pushUndo();
  const cw = meshSelectionWorldCentroid(ctx);
  const axisWorld = axisKey ? AXIS_VECTORS[axisKey] : viewAxisOf(cw);
  modal = {
    type: 'mesh-rotate', objId: ctx.obj.id, idx: ctx.idx, pts: ctx.pts, mesh: ctx.mesh,
    centroid: cw, axis: axisWorld, axisKey: axisKey || null,
    angle: 0, lastAngle: screenAngleAt(clientX, clientY, cw),
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

/** 把「每个选中顶点的新局部坐标」写成一份新网格并存进物体（模态拖动期间直接用） */
function writeMeshVerts(objId, mesh, idx, localPositions) {
  const next = {
    positions: new Float64Array(mesh.positions),
    faces: mesh.faces.map(f => f.slice()),
  };
  idx.forEach((vi, j) => {
    next.positions[vi * 3] = localPositions[j][0];
    next.positions[vi * 3 + 1] = localPositions[j][1];
    next.positions[vi * 3 + 2] = localPositions[j][2];
  });
  setEditableMeshDirect(objId, next);
}

export function updateMeshGrab(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'mesh-grab') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  const p = rayOnViewPlane(clientX, clientY, m.centroid);
  if (!p) return;
  if (!m.startPoint) { m.startPoint = { x: p.x, y: p.y, z: p.z }; return; }
  let world = [p.x - m.startPoint.x, p.y - m.startPoint.y, p.z - m.startPoint.z];
  // 键盘输入态（Blender 的 `G` `3` `回车`）：位移大小取**输入的精确值**，方向取轴约束；
  // 没有轴约束时用本次拖动已经给出的方向，再退到视图平面上的世界 X 轴。
  // 方向必须与鼠标路径共用同一个状态，否则「先拖再输数」会跳一下。
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    const aw = m.axisWorld || (m.axisKey ? AXIS_VECTORS[m.axisKey] : null);
    const dir = aw || norm3(m.__lastWorld || [0, 0, 0]) || [1, 0, 0];
    const v = Number(m.__typed);
    world = [dir[0] * v, dir[1] * v, dir[2] * v];
  } else {
    m.__lastWorld = [world[0], world[1], world[2]];
  }
  if (m.axisWorld) {
    const a = m.axisWorld;
    const d = world[0] * a[0] + world[1] * a[1] + world[2] * a[2];
    world = [a[0] * d, a[1] * d, a[2] * d];
  }
  const shown = m.axisWorld
    ? world[0] * m.axisWorld[0] + world[1] * m.axisWorld[1] + world[2] * m.axisWorld[2]
    : Math.hypot(world[0], world[1], world[2]);
  const spec = pushModalHud('move', shown, m);
  const k = spec.snapped && shown !== 0 ? spec.value / shown : 1;
  // 换算走 `core/mesh-edit-math.js` 的纯函数（进出都是普通数组）。
  // 别在这里手写「世界位移 → 局部位移」：上一版就是这么写出 `local[0]` 的
  // （`worldDeltaToLocal` 返回 THREE.Vector3，没有下标访问），顶点被写成 NaN、网格整块消失。
  const next = moveVertsByWorldDelta(m.pts, [world[0] * k, world[1] * k, world[2] * k], objectWorldMatrix(obj));
  writeMeshVerts(m.objId, m.mesh, m.idx, next);
  rebuildPoints();
}

export function updateMeshScale(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'mesh-scale') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  let factor;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) factor = Number(m.__typed);
  else {
    factor = Math.max(0.02, 1 + (clientX - m.startClient.x) * 0.01);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  }
  m.factor = factor;
  pushModalHud('scale', factor, m);
  // 轴约束要在**世界**空间判：网格顶点是局部坐标，所以纯函数里先变到世界、缩完再变回来
  const k = scaleAxesFrom(m, factor);
  const next = scaleVerts(m.pts, m.centroid, k, objectWorldMatrix(obj));
  writeMeshVerts(m.objId, m.mesh, m.idx, next);
  rebuildPoints();
}

export function updateMeshRotate(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'mesh-rotate') return;
  const obj = getObject(m.objId);
  if (!obj) return;
  let rawDeg;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) rawDeg = Number(m.__typed);
  else {
    const a = screenAngleAt(clientX, clientY, m.centroid);
    let d = a - m.lastAngle;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    m.angle += d;
    m.lastAngle = a;
    rawDeg = m.angle * RAD2DEG;
  }
  const spec = pushModalHud('rotate', rawDeg, m);
  // 绕「过选中重心、方向为旋转轴」的轴旋转：纯函数里在**世界**空间算，再变回局部
  const next = rotateVerts(m.pts, m.centroid, m.axis, spec.value * DEG2RAD, objectWorldMatrix(obj));
  writeMeshVerts(m.objId, m.mesh, m.idx, next);
  rebuildPoints();
}

// —— 编辑模式的算子参数模态（§7.1.3.5：挤出/内插面/倒角/环切滑移）——
//
// Blender 的算子是「执行后就地调参」：按下去之后鼠标一动就改量、直接输数字给精确值、
// 回车确认、Esc 取消。这里与模态变换同构：进模态时 `pushUndo()` 一次，并记下**算子执行前**
// 的网格（`base`），之后每改一次参数都从 `base` 重算一遍——算子都是纯函数，重算很便宜，
// 而且不会出现「在结果上再叠一次」的累积误差（拖回来能精确回到原状）。
//
// 鼠标映射用**屏幕横向位移 × 每像素世界单位**（`worldPerPixel()`，与拉高相共用）：
// 往右拖 = 变大/挤出，往左拖 = 变小（挤出可以为负 = 往里挤；内插/倒角钳到 0 以上）。

/** 算子清单：HUD 文案、单位、**默认量**（相对网格尺度的倍数）、是否允许负值、需要什么选择 */
const MESH_OPS = {
  extrude: { label: 'hud.opExtrude', unit: 'hud.unitWorld', defaultMul: 1, signed: true, needs: 'face' },
  inset: { label: 'hud.opInset', unit: 'hud.unitWorld', defaultMul: 0.25, signed: false, needs: 'face' },
  bevel: { label: 'hud.opBevel', unit: 'hud.unitWorld', defaultMul: 0.2, signed: false, needs: 'edgeOrVert' },
};

/** 网格尺度提示：包围盒最长边的 1/4（与 object-actions 的默认量级同源） */
function meshScaleHintOf(mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return (Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1) * 0.25;
}

/**
 * 进入算子参数模态。菜单/工具列表点算子时走它。
 *
 * **进场就按默认量算一遍**（Blender 的算子也是「先执行、再就地调参」）：菜单点下去立刻能看到
 * 结果，然后鼠标左右移动调量、输数字给精确值、回车确认、Esc 取消。
 * 早先是「按默认量直接应用、没有调参」，用户只能做完再撤销重来。
 *
 * @param {'extrude'|'inset'|'bevel'} op
 * @param {{clientX?:number, clientY?:number}} [opts] 起点（默认取最后一次鼠标位置）
 * @returns {boolean} 是否真的进了模态（选择不满足要求时 false，调用方给提示）
 */
export function enterMeshOp(op, opts = {}) {
  const def = MESH_OPS[op];
  if (!def) return false;
  const obj = meshEditTarget();
  if (!obj) return false;
  const mesh = editableMeshOfObject(obj);
  if (!mesh) return false;
  const mode = getElementMode();
  const faces = selectedFaceList();
  const edges = selectedEdgeList();
  const verts = selectedVertList();
  if (def.needs === 'face' && !faces.length) return false;
  if (def.needs === 'edgeOrVert' && !edges.length && !verts.length) return false;
  pushUndo();
  const scale = meshScaleHintOf(mesh);
  const baseParam = def.defaultMul * scale;      // 默认量：网格尺度的固定倍数（大小物体都不失衡）
  modal = {
    type: 'mesh-op', op, objId: obj.id, mode,
    base: cloneMesh(mesh),
    faces: faces.slice(), edges: edges.slice(), verts: verts.slice(),
    param: baseParam, baseParam,
    scale,
    startClient: { x: opts.clientX != null ? opts.clientX : lastMouse.x, y: opts.clientY != null ? opts.clientY : lastMouse.y },
    __hudTextKey: def.label,
    __hudUnitKey: def.unit,
    __hint: 'hud.opHint',
    lastIds: null,
    applied: false,
  };
  controls.enabled = false;
  afterModalStart();                 // 先亮 HUD（引导句）
  applyMeshOpModal({ keepHint: true });  // 再按默认量真的算一遍，屏幕上立刻有东西
  return true;
}

/**
 * 从 `base` 按当前参数重算一次算子结果并直接写进物体（拖动期间不推命令，见 setEditableMeshDirect）。
 * @param {{keepHint?:boolean}} [opts] `keepHint` 时保留进场引导句（进场那一次用）
 */
function applyMeshOpModal(opts = {}) {
  const m = modal;
  if (!m || m.type !== 'mesh-op') return;
  if (!opts.keepHint) delete m.__hint;   // 开始调参了就不再显示引导句，改显示真实读数
  const def = MESH_OPS[m.op];
  const p = def.signed ? m.param : Math.max(0, m.param);
  let res = null;
  if (m.op === 'extrude') res = extrudeFaces(m.base, m.faces, { delta: p });
  else if (m.op === 'inset') res = insetFaces(m.base, m.faces, { amount: p });
  else if (m.op === 'bevel') {
    res = m.verts.length ? bevelVertices(m.base, m.verts, { amount: p }) : bevelEdges(m.base, m.edges, { amount: p });
  }
  if (!res || !res.mesh) return;
  // 确认后要自动选中的新元素（Blender 也是算完就选中刚做出来的那圈面/边）
  m.lastIds = m.op === 'bevel' ? null : (res.newFaces || null);
  m.lastMode = m.op === 'bevel' ? null : 'face';
  m.applied = true;
  setEditableMeshDirect(m.objId, res.mesh);
  m.__hudTextArgs = null;
  pushModalHud('move', p, m);
  rebuildPoints();
}

/**
 * 算子模态的鼠标更新：**横向位移叠加在默认量上**（Blender 的手感：进场先给一个默认值，
 * 鼠标一动就在它上面加减，所以「拖回起点」= 回到默认量，而不是归零）。
 *
 * 挤出按**带符号**的位移（往左拖 = 往里挤，方向是选中面的平均法线）；
 * 内插面 / 倒角按**距离**（往哪边拖都是变大）——它们的量没有负值，用带符号位移会出现
 * 「往左拖没反应」（实测：起点取自菜单/面板那边时位移本来就是负的）。
 */
export function updateMeshOp(clientX) {
  const m = modal;
  if (!m || m.type !== 'mesh-op') return;
  const def = MESH_OPS[m.op];
  delete m.__hint;
  const dx = (clientX - m.startClient.x) * worldPerPixel();
  m.param = m.baseParam + (def.signed ? dx : Math.abs(dx));
  applyMeshOpModal();
}

/**
 * 环切滑移（Blender 的 `Ctrl+R` 之后那一步）：进入时固定 `t = 0.5`，之后鼠标左右移动
 * 让切线沿**边环**滑动，回车确认。同样从 `base` 重算，所以左右拖回来能精确回到 0.5。
 */
export function enterMeshLoopCut(opts = {}) {
  const obj = meshEditTarget();
  if (!obj) return false;
  const mesh = editableMeshOfObject(obj);
  if (!mesh) return false;
  const edges = selectedEdgeList();
  if (edges.length !== 1) return false;         // 环切要从**一条**边起步（Blender 也是先选一条边）
  pushUndo();
  modal = {
    type: 'mesh-loopcut', objId: obj.id,
    base: cloneMesh(mesh),
    edgeKey: edges[0],
    t: 0.5,
    startClient: { x: opts.clientX != null ? opts.clientX : lastMouse.x, y: opts.clientY != null ? opts.clientY : lastMouse.y },
    __hudTextKey: 'hud.opLoopCut',
    __hudUnitKey: 'hud.unitPercent',
    __hint: 'hud.opHint',
    lastEdges: null,
    applied: false,
  };
  controls.enabled = false;
  afterModalStart();
  applyMeshLoopCutModal({ keepHint: true });   // 进场就切在 50%，然后拖动滑移
  return true;
}

function applyMeshLoopCutModal(opts = {}) {
  const m = modal;
  if (!m || m.type !== 'mesh-loopcut') return;
  if (!opts.keepHint) delete m.__hint;
  const res = loopCut(m.base, m.edgeKey, m.t);
  if (!res || !res.mesh) return;
  m.lastEdges = res.newEdges || null;
  m.applied = true;
  setEditableMeshDirect(m.objId, res.mesh);
  pushModalHud('ratio', m.t * 100, m);
  rebuildPoints();
}

export function updateMeshLoopCut(clientX) {
  const m = modal;
  if (!m || m.type !== 'mesh-loopcut') return;
  delete m.__hint;
  // 300px 走完 0..1：手感上「一格像素一点点」，又不用拖很远
  m.t = Math.min(0.98, Math.max(0.02, 0.5 + (clientX - m.startClient.x) / 300));
  applyMeshLoopCutModal();
}

/**
 * 收掉当前模态但**不回退几何**——模式切换时用。
 *
 * 为什么需要它：`Tab` / 模式下拉 / 换目标都会切模式，而模态是**属于那个模式**的。
 * 不处理的话模态会一直挂着，下一次点视口会被当成「确认」，把上一个模式的算子落到新模式里
 * （走查 §13.5-37 → §13.5-39 抓到的：倒角模态漏到了下一项的框选上）。
 * 与 Esc 的区别是**不回退**：用户是主动切走的，屏幕上已经看到的几何就该留下。
 */
function dropModal() {
  const m = modal;
  if (!m) return;
  if ((m.type === 'mesh-op' || m.type === 'mesh-loopcut') && !m.applied) popUndo();
  if (m.type === 'mesh-knife') setKnifePreview([]);
  endPrimitiveCreate(m);
  modal = null;
  controls.enabled = true;
  resetWorldAxisState();
  hideModalHud();
  hideAngleDial();
  updateGizmoFrame();
  setGizmoHover(null, null, null, false);
}

// 模式一变就把还开着的编辑模态收掉（见 dropModal）。`modeSyncGuard` 挡住
// confirmModal 自己触发的通知（它内部会 setElementMode/selectElements 去选中新面）。
let modeSyncGuard = false;
onModeChanged(() => {
  if (modeSyncGuard || !modal) return;
  if (/^(mesh|pt)-/.test(modal.type)) dropModal();
});

// —— 切割：交互式折线（§7.1.3.6）——
//
// Blender 的 `K` 切割是「在网格上点几下画一条切线，回车切开」。这里同样：每个左键点在
// **网格表面**求交取点（`rayHitTriangles`，世界空间）、预览线实时画出来、`Backspace` 退一点、
// 回车切割、`Esc`/右键取消。点的是表面点而不是屏幕点——否则切线会悬在空中、
// `knifeByPolyline` 拿到的点不在网格上（它内部按「折线段 + 视线方向」构平面切）。

/** 相机 → 屏幕点的世界射线（`{origin, dir}` 都是普通数组，方便交给纯函数） */
function screenRay(clientX, clientY) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
}

export function enterMeshKnife(opts = {}) {
  const obj = meshEditTarget();
  if (!obj) return false;
  const mesh = editableMeshOfObject(obj);
  if (!mesh) return false;
  pushUndo();
  modal = {
    type: 'mesh-knife', objId: obj.id,
    base: cloneMesh(mesh),
    // 世界空间三角形表：取点用（物体没动，整段模态里有效）
    world: meshEditWorldTriangles(obj),
    points: [],          // 世界空间
    applied: false,
    __hudTextKey: 'hud.opKnife',
    __hudUnitKey: null,
    __hint: 'hud.knifeHint',
  };
  controls.enabled = false;
  afterModalStart();
  setKnifePreview([]);
  return true;
}

/** 左键：在网格表面取一个点（取不到就什么都不做，不猜屏幕点） */
export function addKnifePoint(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'mesh-knife') return false;
  const ray = screenRay(clientX, clientY);
  const hit = rayHitTriangles(m.world, ray.origin, ray.dir);
  if (!hit) return false;
  const last = m.points[m.points.length - 1];
  // 同一个位置连点两下不该产生零长度折线段（那会让 knifeByPolyline 拿不到方向）
  if (last && Math.hypot(hit.point[0] - last[0], hit.point[1] - last[1], hit.point[2] - last[2]) < 1e-6) return false;
  m.points.push(hit.point);
  setKnifePreview(m.points);
  pushModalHud('move', m.points.length, m);
  return true;
}

export function undoKnifePoint() {
  const m = modal;
  if (!m || m.type !== 'mesh-knife' || !m.points.length) return false;
  m.points.pop();
  setKnifePreview(m.points);
  return true;
}

/** 回车：按折线真的切。点少于 2 个时什么都不做（一条线都画不出来） */
function applyMeshKnifeModal() {
  const m = modal;
  if (!m || m.type !== 'mesh-knife') return false;
  if (m.points.length < 2) return false;
  const obj = getObject(m.objId);
  if (!obj) return false;
  // 折线点是世界空间；网格是局部的 —— 与其它模态同一套换算（`worldPointToLocal`）
  const local = m.points.map(p => worldPointToLocal(obj, p));
  const res = knifeByPolyline(m.base, local);
  if (!res || !res.mesh) return false;
  m.applied = true;
  setEditableMeshDirect(m.objId, res.mesh);
  rebuildPoints();
  return true;
}

// —— 交互式新建图元（§7.3：拖动定底面 → 拉高 → 确认） ——
//
// 物体在选菜单时就建好了（默认尺寸），所以整个交互过程**不需要专门的预览管线**——
// 改 params/pos 就是改预览本身（属性面板与视口都走同一份求值）。好处是所见即所得，
// 代价是每帧写一次命令，所以用 `coalesce` 合并成一步撤销。

// 地面平面求交：y = 0（本编辑器 Y-up）。返回世界坐标或 null。
export function groundPointAt(clientX, clientY) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane, hit) ? [hit.x, 0, hit.z] : null;
}

/** 视口竖直方向「1 像素 = 多少世界单位」——拉高时把屏幕位移换算成高度 */
function worldPerPixel() {
  const rect = renderer.domElement.getBoundingClientRect();
  const dist = Math.max(0.1, camera.position.distanceTo(controls.target));
  return 2 * dist * Math.tan(DEG2RAD * camera.fov / 2) / Math.max(1, rect.height);
}

/**
 * 进入交互式新建：`phase` 从 `'base'` 开始。
 * @param {string} objId 已经建好的物体（默认尺寸）
 * @param {string} primitive
 * @param {{clientX?:number, clientY?:number}} [opts] 按下点：给了它就把锚点定在按下处
 *        （于是**第一次移动就已经在拖尺寸**，不会白吞一段位移）
 */
export function enterPrimitiveCreate(objId, primitive, opts = {}) {
  const obj = getObject(objId);
  if (!obj) return false;
  // 这里**不推撤销快照**：整个「新建 + 拖尺寸」在用户心里是一步，而物体本身是命令栈里的一条
  // 「新建物体」——再推一份快照会让第一次 Ctrl+Z 只是「变小/回到默认尺寸」，第二次才删物体
  // （用户报的）。所以尺寸改动直接写、不进撤销栈：一次 Ctrl+Z 就把新物体整个撤掉。
  // 取消（Esc）要还原参数，用这份**内存快照**（不进撤销栈）就够了。
  const press = (opts.clientX != null && opts.clientY != null) ? groundPointAt(opts.clientX, opts.clientY) : null;
  // 拖动期间**把物体的点云藏起来**，只画线框（见 `scene/create-preview.js`）：
  // 用户报的「选底面时就已经是一个有体积的方盒」在点云上尤其明显。确认/取消时还原。
  const wasVisible = obj.visible !== false;
  const prevSnapshot = { params: { ...obj.params }, pos: obj.transform && Array.isArray(obj.transform.pos) ? obj.transform.pos.slice() : null };
  obj.visible = false;
  invalidateObjectPreview();
  modal = {
    type: 'primitive-create', objId, primitive,
    phase: 'base', anchor: press, base: null, height: MIN_SIZE, startY: 0,
    pressX: opts.clientX, pressY: opts.clientY,
    prevVisible: wasVisible,
    prev: prevSnapshot,
    // 进场先给一句「该做什么」：没有提示时用户看到物体已经在那儿了，
    // 就会以为「点了菜单就直接建好了」——两相交互等于白做（用户报过这个）。
    __hint: 'hud.createBase',
  };
  afterModalStart();
  // 提示要**立刻**出现（afterModalStart 之后 HUD 才可用），不等到第一次按下
  pushModalHud('size', 0, modal);
  showCreatePreview({ kind: 'box', cx: 0, cz: 0 });   // 尺寸为 0 → 什么都不画
  return true;
}

/** 交互式新建的线框预览：把「当前这一相」的尺寸交给覆盖层 */
function previewCreate(m, base, height, phase) {
  const kind = primitiveShapeKind(m.primitive) === 'radial' ? 'radial' : 'box';
  if (kind === 'radial') {
    showCreatePreview({ kind, cx: base.cx, cz: base.cz, radius: base.radius, height, phase });
  } else {
    showCreatePreview({ kind, cx: base.cx, cz: base.cz, width: base.width, depth: base.depth, height, phase });
  }
}

/** 新建结束时收尾：还原物体可见性 + 收起线框（确认 / 取消 / 切模式都要走） */
function endPrimitiveCreate(m) {
  if (!m || m.type !== 'primitive-create') return;
  // 创建工具**用一次就结束**：不结束的话每次点视口都会再建一个物体，
  // 「点选/取消选中」全都失效，工具栏上还会同时亮着创建工具与视图工具（用户报的）。
  cancelPrimitiveTool();
  hideCreatePreview();
  const obj = getObject(m.objId);
  if (!obj) return;
  obj.visible = m.prevVisible !== false;
  invalidateObjectPreview();
}

function writePrimitive(m, base, height) {
  const obj = getObject(m.objId);
  if (!obj) return;
  const r = primitiveFromDrag(m.primitive, base, height);
  // 只覆盖这一次拖出来的那几个尺寸键与位置：分段数等保持物体自己的值
  obj.params = { ...obj.params, ...r.params };
  if (obj.transform) obj.transform.pos = r.pos.slice();
  invalidateObject(m.objId);
  invalidateObjectPreview();
  rebuildPoints();
}

export function updatePrimitiveCreate(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'primitive-create') return;
  if (!getObject(m.objId)) return;
  if (m.phase === 'base') {
    delete m.__hint;   // 开始拖了就不再显示引导句，改显示真实尺寸
    const p = groundPointAt(clientX, clientY);
    if (!p) return;
    if (!m.anchor) m.anchor = p;
    const raw = baseFromGroundPoints(m.anchor, p);
    m.base = raw;
    const shown = primitiveShapeKind(m.primitive) === 'box' ? raw.width : raw.radius;
    const spec = pushModalHud('size', shown, m);
    // Ctrl 吸附：把「相对锚点的那一段」按倍数缩到吸附值，读数与实际一致
    const k = spec.snapped && shown !== 0 ? spec.value / shown : 1;
    const snapped = baseFromGroundPoints(m.anchor, [
      m.anchor[0] + (p[0] - m.anchor[0]) * k, 0,
      m.anchor[2] + (p[2] - m.anchor[2]) * k,
    ]);
    // 输入态下数值由 applyTypedModalValue 负责，这里不要用鼠标覆盖掉
    if (m.__typed == null) {
      // **底面这一相不要体积**：高度压在 MIN_SIZE（一张平板），而且拖动期间物体是隐藏的，
      // 屏幕上只有线框——Blender 的 Add Cube 工具就是这个观感。
      writePrimitive(m, snapped, MIN_SIZE);
      previewCreate(m, snapped, MIN_SIZE, 'base');
    }
    return;
  }
  // 第二相：有高度的图元（box/cylinder/cone）拉高；平面与球/环体没有高度，改为二次精修尺寸。
  // 起点是 `heightAtRelease`（有高度的从 MIN_SIZE 起 = **鼠标没动就没有高度**）。
  const dy = m.startY - clientY;
  const raw = (m.heightAtRelease != null ? m.heightAtRelease : MIN_SIZE) + dy * worldPerPixel();
  const spec = pushModalHud('size', raw, m);
  if (m.__typed != null) return;
  if (growsByHeight(m.primitive)) {
    m.height = Math.max(MIN_SIZE, spec.value);
    writePrimitive(m, m.base, m.height);
    previewCreate(m, m.base, m.height, 'height');
  } else {
    const size = Math.max(MIN_SIZE, spec.value);
    const base = { ...m.base, width: size, depth: size, radius: size / 2 };
    writePrimitive(m, base, 0);
    previewCreate(m, base, 0, 'base');
  }
}

// —— 待建图元：添加菜单选中的「创建工具」（§7.3） ——
//
// 用户要求（对齐 Blender 的 Add Cube 工具）：在添加菜单里选中图元**不建任何物体**，
// 只是把工具切成「创建 <图元>」；物体在视口里**左键按下**那一刻才建。
// 早先是「菜单一点就建好一个默认尺寸的物体、然后进入跟随鼠标改尺寸的模态」，
// 于是「点完菜单、鼠标一动就冒出一个大方块」——用户直接报了这是个明显错误。

/** 选中一个图元作为「待建工具」（添加菜单的两条路径都调它）。返回是否接受 */
export function beginPrimitiveTool(primitive) {
  if (!PRIMITIVES.includes(primitive)) return false;
  // 编辑模式下不接：新建的物体在编辑模式里没有明确落点（用户要求「新增物体工具在编辑模式要禁用」）
  if (isEditableMode()) return false;
  state.createPrimitive = primitive;
  setCreateTool(primitive);
  refreshModeBar();
  return true;
}

/** 取消「待建工具」：Esc / 视口右键 / 工具条上那个按钮 / 切到别的工具都走这一条 */
export function cancelPrimitiveTool() {
  if (!state.createPrimitive) return false;
  state.createPrimitive = null;
  setCreateTool(null);
  refreshModeBar();
  return true;
}

/**
 * 视口左键按下：真的建物体。曲线（`primitiveShapeKind === 'none'`）没有底面/高度语义，
 * 建完即止；其余进入 `§7.3` 的两相模态（拖底面 → 拉高 → 确认）。
 *
 * 建物体这一步要动态 import `ui/object-actions.js`：本模块与它有一圈静态引用
 * （object-actions → prop-panel → interaction），静态引会变成循环。
 */
function spawnPendingPrimitive(clientX, clientY) {
  const primitive = state.createPrimitive;
  if (!primitive) return false;
  const ground = groundPointAt(clientX, clientY) || [0, 0, 0];
  void import('../ui/object-actions.js').then((m) => {
    const created = m.createObjectUI('mesh', { params: { primitive }, pos: [ground[0], 0, ground[2]] });
    if (!created) return;
    if (primitiveShapeKind(primitive) === 'none') { cancelPrimitiveTool(); return; }
    enterPrimitiveCreate(created.id, primitive, { clientX, clientY });
  }).catch(() => { /* 交互层不可用时什么都不建 */ });
  return true;
}

/** 从「底面」相切到「高度」相（松手时调用） */
export function advancePrimitiveCreate(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'primitive-create' || m.phase !== 'base') return;
  // 点一下没拖：按**默认尺寸**就地建好，不再进高度相（Blender 的 Add Cube 工具同此）。
  // 判据是位移而不是「base 为空」——手抖 1-2px 也算点一下。
  const moved = m.pressX == null ? true
    : Math.abs(clientX - m.pressX) >= 3 || Math.abs(clientY - m.pressY) >= 3;
  if (!moved) {
    const base = tidyBase(baseFromGroundPoints(m.anchor, m.anchor), 1);
    writePrimitive(m, base, 1);
    confirmModal();
    return;
  }
  const base = tidyBase(m.base || baseFromGroundPoints(null, null), 1);
  m.base = base;
  m.phase = 'height';
  m.__hint = 'hud.createHeight';   // 换相时再提示一次「上下移动定高度」
  m.startY = clientY;
  // 第二相的**起点**：有高度的图元从 MIN_SIZE 起——鼠标不动就没有高度（用户报的
  // 「没拉高就已经有高度了」就是这里原来写成了 `max(0.2, radius)`）；
  // 无高度的图元（平面/球/环体）从刚拖出来的尺寸起，第二相是「二次精修尺寸」。
  m.heightAtRelease = secondPhaseStart(m.primitive, base);
  m.height = m.heightAtRelease;
  previewCreate(m, base, growsByHeight(m.primitive) ? m.height : 0, growsByHeight(m.primitive) ? 'height' : 'base');
  pushModalHud('size', m.height, m);
}

/** 模态开始：立刻显示 HUD（按下去还没动时也要看得见盘和读数） */
function afterModalStart() {
  const kind = hudKindOf(modal && modal.type);
  if (!kind) return;
  showModalHud(kind);
  pushModalHud(kind, kind === 'scale' ? 1 : 0, modal);
}

/**
 * 旋转模态中途换约束轴（`X`/`Y`/`Z`）。
 * 换轴必须**重取起点角**：`updateRotate` 算的是「当前指针角 - 起点角」，起点角属于旧轴的
 * 平面，不重取的话角度会从一个大跳变开始累加。
 * 平面法线一律用规范世界轴（哪怕模态本身在局部空间旋转）——用户按 X 要的是「绕世界 X」，
 * 局部空间的换算在写回时由 `axisKey` 负责。
 */
function setRotateAxisKey(m, axisKey) {
  const { axArr, u, v } = rotationBasis(axisKey, AXIS_VECTORS[axisKey]);
  m.axis = axArr;
  m.axisKey = axisKey;
  m.axisIndex = AXIS_INDEX[axisKey] ?? 1;
  m.u = u;
  m.v = v;
  const p = rayOnAxisPlane(lastMouse.x, lastMouse.y, axArr, m.centroid);
  m.startAngle = p ? angleInBasis(p, m.centroid, u, v) : 0;
}

// —— 物体级模态变换（§7.1 物体模式的 G/R/S）——
//
// 为什么单独一套而不是复用上面那套：上面那套改的是**粒子/函数对象/组/摄像机**（旧模型），
// 物体模式下要改的是 `obj.transform`。两者的数据落点、枢轴、可用轴都不同，
// 硬塞进同一个分支只会让「到底改了谁」变得难查。HUD 是共用的（`pushModalHud`）。
//
// 枢轴用**物体自己的原点**（`transform.pos`）：与 Blender 单选一个物体、轴心点默认
// 「中位点」的行为一致；因此旋转/缩放不改 `pos`，只改 `rot`/`scl`。
//
// 撤销走**快照栈**（`pushUndo()` 一次 + 拖动期间直接写），与其它模态算子一致：
// 一次拖动 = 一步撤销、`Esc` 能原样退回。属性面板那条路走的是命令栈（§12），
// 两套栈的合一是既有的迁移工作（见文档 §18 的待办），这里不混用。

/** 当前是否该走「物体级」模态：物体模式、选中了物体，且没有更具体的旧模型选择。
 *  编辑类模式下**一律返回 null**——那时 `G/R/S` 该改的是控制点，不是物体（§7.1）。 */
export function objectTransformTarget() {
  if (isEditableMode()) return null;
  if (!state.selectedObject) return null;
  if (state.selected.size || state.selectedFunction || state.selectedGroup) return null;
  if (state.selectedCamera || state.selectedText || state.selectedAudio) return null;
  const obj = getObject(state.selectedObject);
  if (!obj || !obj.transform || obj.locked) return null;
  return obj;
}

// 物体变换改了要同时作废两处缓存：求值（预览点）+ 视口预览签名
function afterObjectTransform() {
  invalidateObject(state.selectedObject);
  invalidateObjectPreview();
  rebuildPoints();
}

function writeObjectTransform(objId, patch) {
  const obj = getObject(objId);
  if (!obj || !obj.transform) return;
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    obj.transform[k] = Array.isArray(v) ? v.slice() : v;
  }
  afterObjectTransform();
}

export function enterObjectGrab(clientX, clientY, axis, face) {
  const obj = objectTransformTarget();
  if (!obj) return false;
  pushUndo();
  modal = {
    type: 'obj-grab', objId: obj.id,
    startPos: obj.transform.pos.slice(), centroid: obj.transform.pos.slice(),
    axis: axis || null, axisKey: axis || null, face: face || null,
  };
  setDragAxisHighlight();
  controls.enabled = false;
  afterModalStart();
  return true;
}

export function enterObjectRotate(clientX, clientY, axisKey) {
  const obj = objectTransformTarget();
  if (!obj) return false;
  pushUndo();
  const c = obj.transform.pos.slice();
  const key = axisKey || null;
  // 不给轴就绕视线轴（Blender 的 R 默认绕屏幕法线方向）
  const axisWorld = key ? AXIS_VECTORS[key] : viewAxisOf(c);
  const { axArr, u, v } = rotationBasis(key || 'Z', axisWorld);
  const p0 = rayOnAxisPlane(clientX, clientY, axArr, c);
  modal = {
    type: 'obj-rotate', objId: obj.id, centroid: c,
    startRot: obj.transform.rot.slice(),
    axis: axArr, axisKey: key, axisIndex: key ? (AXIS_INDEX[key] ?? 1) : 0,
    u, v, startAngle: p0 ? angleInBasis(p0, c, u, v) : 0,
  };
  controls.enabled = false;
  afterModalStart();
  return true;
}

// 面手柄 → 它同时缩放的那两个轴（与 Blender 的缩放面手柄一致；表在 gizmo-layout.js）
export const GIZMO_SCALE_PLANE_AXES = SCALE_PLANE_AXES;
// 探测方向的最短长度：光标几乎压在枢轴上时 s0→0，倍数会炸成天文数字
const MIN_SCALE_PROBE_PX = 14;

/**
 * 缩放拖拽的「探测方向」：枢轴在屏幕上的位置 + 沿轴（或轴对的对角）方向的单位向量。
 * 拖动时把光标位置投影到这个方向上，倍数 = 当前投影 / 按下时投影。
 *
 * 为什么不用「鼠标横向位移 × 0.01」：那样缩小只能靠往回拖，与「拖动的是哪根轴」无关；
 * Blender 的手感是**光标沿该轴离枢轴多远，物体就放大多少倍**——往外拖变大、往内拖变小，
 * 与从哪个方向靠近枢轴无关。轴手柄/面手柄都走同一套，只是方向向量不同。
 */
function scaleProbe(centroid, axes, gizmoScale) {
  const o = projectToScreen(centroid[0], centroid[1], centroid[2]);
  let dx = 0, dy = 0, dz = 0;
  if (axes.length === 0) return { ox: o.x, oy: o.y, ux: 0, uy: 0, radial: true };
  for (const ax of axes) {
    const v = AXIS_VECTORS[ax];
    dx += v[0] * 0.6 * gizmoScale; dy += v[1] * 0.6 * gizmoScale; dz += v[2] * 0.6 * gizmoScale;
  }
  const tip = projectToScreen(centroid[0] + dx, centroid[1] + dy, centroid[2] + dz);
  let ux = tip.x - o.x, uy = tip.y - o.y;
  const len = Math.hypot(ux, uy);
  if (len < 1e-6) return { ox: o.x, oy: o.y, ux: 0, uy: 0, radial: false, flat: true };
  return { ox: o.x, oy: o.y, ux: ux / len, uy: uy / len, radial: false };
}

/** 光标在探测方向上的带符号像素投影（radial 探测时退化为到枢轴的距离） */
function probeValue(probe, clientX, clientY) {
  if (!probe) return 0;
  const rect = renderer.domElement.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  if (probe.radial) return Math.hypot(px - probe.ox, py - probe.oy);
  return (px - probe.ox) * probe.ux + (py - probe.oy) * probe.uy;
}

/**
 * 进入物体缩放模态。
 * @param {number} clientX
 * @param {number} clientY
 * @param {string|null} axisKey 轴手柄拖拽时的轴
 * @param {string|null} faceKey 面手柄拖拽时的面（同时缩该面内的两个轴）
 * @param {{handle?:boolean}} [opts] `handle` = 从 gizmo 手柄发起（按探测方向算倍数）；
 *        不带则为键盘 `S`（沿用「鼠标横向位移 × 0.01」，与模态 HUD 的既有手感一致）。
 */
export function enterObjectScale(clientX, clientY, axisKey, faceKey, opts = {}) {
  const obj = objectTransformTarget();
  if (!obj) return false;
  pushUndo();
  // 枢轴取 gizmo 实际所在位置（与用户看到的把手一致），不是物体原点
  const centroid = [gizmoGroup.position.x, gizmoGroup.position.y, gizmoGroup.position.z];
  const handle = !!opts.handle;
  const axes = faceKey ? (GIZMO_SCALE_PLANE_AXES[faceKey] || []) : (axisKey ? [axisKey] : []);
  const probe = (handle && axes.length) ? scaleProbe(centroid, axes, gizmoGroup.scale.x || 1) : null;
  modal = {
    type: 'obj-scale', objId: obj.id, centroid,
    startScl: obj.transform.scl.slice(), startClient: { x: clientX, y: clientY },
    axisKey: axisKey || null, face: faceKey || null, axes, handle, probe,
  };
  if (probe) {
    let s0 = probeValue(probe, clientX, clientY);
    // 按下点太靠近枢轴：用一个最小基准，避免第一帧倍数爆炸
    if (Math.abs(s0) < MIN_SCALE_PROBE_PX) s0 = (s0 < 0 ? -1 : 1) * MIN_SCALE_PROBE_PX;
    modal.startProbe = s0;
  }
  controls.enabled = false;
  afterModalStart();
  return true;
}

export function updateObjectGrab(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'obj-grab') return;
  if (!getObject(m.objId)) return;
  let d, shown;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    shown = Number(m.__typed);
    d = typedMoveDelta(m, shown);
  } else {
    const delta = grabDelta(clientX, clientY, m);
    if (!delta) return;
    m.__lastDelta = delta;
    const axisVec = m.axis ? AXIS_VECTORS[m.axis] : null;
    shown = axisVec
      ? delta[0] * axisVec[0] + delta[1] * axisVec[1] + delta[2] * axisVec[2]
      : Math.hypot(delta[0], delta[1], delta[2]);
    const spec0 = pushModalHud('move', shown, m);
    const k = spec0.snapped && shown !== 0 ? spec0.value / shown : 1;
    d = [delta[0] * k, delta[1] * k, delta[2] * k];
  }
  pushModalHud('move', shown, m);
  writeObjectTransform(m.objId, {
    pos: [m.startPos[0] + d[0], m.startPos[1] + d[1], m.startPos[2] + d[2]],
  });
}

export function updateObjectRotate(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'obj-rotate') return;
  if (!getObject(m.objId)) return;
  let rawDeg;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    rawDeg = Number(m.__typed);
  } else {
    const p1 = rayOnAxisPlane(clientX, clientY, m.axis, m.centroid);
    if (!p1) return;
    rawDeg = (angleInBasis(p1, m.centroid, m.u, m.v) - m.startAngle) * RAD2DEG;
  }
  const spec = pushModalHud('rotate', rawDeg, m);
  writeObjectTransform(m.objId, { rot: applyWorldRotation(m.startRot, m.axis, spec.value * DEG2RAD) });
}

export function updateObjectScale(clientX, clientY) {
  const m = modal;
  if (!m || m.type !== 'obj-scale') return;
  if (!getObject(m.objId)) return;
  let factor;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    factor = Number(m.__typed);
  } else if (m.handle && m.probe) {
    // gizmo 手柄拖拽：倍数 = 光标在探测方向上的投影 / 按下时的投影
    factor = probeValue(m.probe, clientX, clientY) / m.startProbe;
    if (!Number.isFinite(factor) || factor <= 0) factor = 0.01;
    factor = Math.max(0.01, factor);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  } else {
    factor = Math.max(0.02, 1 + (clientX - m.startClient.x) * 0.01);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  }
  pushModalHud('scale', factor, m);
  // 轴约束：只缩被约束的那些轴（面手柄是两个轴），其余保持起始值。
  // `axes` 为空 = 等比缩放（键盘 S 不按轴键时就是这一支）。
  const scl = m.startScl.map((v, i) => {
    if (m.axes && m.axes.length) return m.axes.some(ax => AXIS_INDEX[ax] === i) ? Math.max(0.001, v * factor) : v;
    return Math.max(0.001, v * factor);
  });
  writeObjectTransform(m.objId, { scl });
}

// 将鼠标射线与「过质心、法线为旋转轴」的平面求交，返回交点（世界坐标）
export function rayOnAxisPlane(clientX, clientY, axisVec, centroid) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const normal = new THREE.Vector3(axisVec[0], axisVec[1], axisVec[2]);
  const origin = new THREE.Vector3(centroid[0], centroid[1], centroid[2]);
  const plane = new THREE.Plane(normal, -normal.dot(origin));
  const hit = new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
}

// 移动 gizmo 拖动平面：过质心、垂直于相机朝向，屏幕位移与世界位移天然跟手
export function rayOnViewPlane(clientX, clientY, centroid) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const normal = new THREE.Vector3();
  camera.getWorldDirection(normal);
  const origin = new THREE.Vector3(centroid[0], centroid[1], centroid[2]);
  const plane = new THREE.Plane(normal, -normal.dot(origin));
  const hit = new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
}

export function angleInBasis(point, centroid, u, v) {
  const rel = point.clone().sub(new THREE.Vector3(centroid[0], centroid[1], centroid[2]));
  return Math.atan2(rel.dot(v), rel.dot(u));
}

export function groupRotationValueAt(okey, T) { return rotVectorAt(okey, T); }

// 某 id 的自转向量（spin.x/y/z，度）—— 见 animation.js 的 spinVectorAt。

function posDeltaAt(prefix, T) {
  return ['x', 'y', 'z'].map(c => {
    const tr = findTrackByPr('pos.' + c, prefix);
    return (tr && tr.m === 'op' && tr.kf.length > 0) ? trackValueAt(tr, T, 0) : 0;
  });
}

export function groupPosDeltaAt(okey, T) { return posDeltaAt(okey, T); }
export function fxPosDeltaAt(fxId, T) { return posDeltaAt('f:' + fxId, T); }

export function fxRotationValueAt(fxId, T) { return rotVectorAt('f:' + fxId, T); }

export function fxScaleValueAt(fxId, T) { return fxScaleValuesAt(fxId, T)[0]; }

export function fxScaleValuesAt(fxId, T) {
  return ['x', 'y', 'z'].map(c => {
    const tr = findTrackByPr('scl.' + c, 'f:' + fxId);
    return (tr && tr.kf.length > 0) ? trackValueAt(tr, T, 1) : 1;
  });
}

// 函数对象当前整体位置 = center + 当前 pos 增量
export function fxCurrentPos(fxId, T) {
  const fx = getFunction(fxId);
  if (!fx) return null;
  const d = fxPosDeltaAt(fxId, T);
  return [fx.center[0] + d[0], fx.center[1] + d[1], fx.center[2] + d[2]];
}

// 函数对象自转/公转快照（旋转值与空间），轴环拖拽与视图环拖拽共用。
function fxSpinSnapshot(fx) {
  const T = Math.round(state.time);
  return {
    T,
    startRot: fxRotationValueAt(fx.id, T),
    startSpin: spinVectorAt('f:' + fx.id, T),
    spinSpace: state.rotMode === 'spin' ? (fx.spinSpace === 'local' ? 'local' : 'world') : 'world',
    rotSpace: state.rotMode === 'orbit' ? (fx.rotSpace === 'local' ? 'local' : 'world') : 'world',
  };
}

// 旋转轴 → 正对相机平面的一组正交基（用于平面求交 + 角度测量）。
// axisVecOverride 可传入世界坐标下的轴向量（局部自转时局部轴已变换到世界）。
export function rotationBasis(axis, axisVecOverride) {
  const axArr = axisVecOverride || AXIS_VECTORS[axis] || AXIS_VECTORS.Y;
  const a = new THREE.Vector3(axArr[0], axArr[1], axArr[2]);
  let u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(a.dot(u)) > 0.9) u.set(0, 1, 0);
  u.crossVectors(a, u).normalize();
  const v = new THREE.Vector3().crossVectors(a, u).normalize();
  return { axArr, u, v };
}

export function enterRotate(clientX, clientY, axis) {
  // 摄像机：旋转 = 绕「看向目标点」公转（逻辑与粒子公转一致）。
  // 局部空间时环轴 = 摄像机看向目标后的自身朝向；世界空间时环轴 = 世界轴。
  const cam = selectedCameraForRotate();
  if (cam && state.tool === 'rotate') {
    pushUndo();
    const T = Math.round(state.time);
    const pose = cameraPoseAt(cam.id, T);
    if (!pose) return;
    const pivot = pose.target;
    const startRot = rotVectorAt('c:' + cam.id, T);
    const rotSpace = cam.rotSpace === 'world' ? 'world' : 'local';
    // 拖动期间冻结朝向与环半径：记录按下瞬间的朝向四元数与「相机到目标」距离
    const startQ = camOrientationQuaternion(cam.id, T) || new THREE.Quaternion();
    const startDist = Math.hypot(pose.pos[0] - pivot[0], pose.pos[1] - pivot[1], pose.pos[2] - pivot[2]);
    let axisWorld = AXIS_VECTORS[axis];
    if (rotSpace === 'local') {
      const v = new THREE.Vector3(axisWorld[0], axisWorld[1], axisWorld[2]).applyQuaternion(startQ);
      axisWorld = [v.x, v.y, v.z];
    }
    const { axArr, u, v } = rotationBasis(axis, axisWorld);
    const p0 = rayOnAxisPlane(clientX, clientY, axArr, pivot);
    const startAngle = p0 ? angleInBasis(p0, pivot, u, v) : 0;
    modal = { type: 'camera-rotate', camId: cam.id, centroid: pivot, axis: axArr, axisKey: axis, axisIndex: AXIS_INDEX[axis] ?? 1, startRot, rotSpace, startQ, startDist, u, v, startAngle };
    setDragAxisHighlight();
    controls.enabled = false;
    return;
  }
  const fx = getFunction(state.selectedFunction);
  if (fx) {
    pushUndo();
    const { T, startRot, startSpin, spinSpace, rotSpace } = fxSpinSnapshot(fx);
    const c = state.rotMode === 'orbit'
      ? orbitCenterAt('f:' + fx.id, state.time)
      : fxCurrentPos(fx.id, T);
    const localAxis = (state.rotMode === 'spin' && spinSpace === 'local') || (state.rotMode === 'orbit' && rotSpace === 'local');
    const axisWorld = localAxis
      ? mat3VecArray(spinMatrix(startSpin, spinSpace), AXIS_VECTORS[axis])
      : AXIS_VECTORS[axis];
    const { axArr, u, v } = rotationBasis(axis, axisWorld);
    const p0 = rayOnAxisPlane(clientX, clientY, axArr, c);
    const startAngle = p0 ? angleInBasis(p0, c, u, v) : 0;
    modal = { type: 'fx-rotate', fxId: fx.id, centroid: c, axis: axArr, axisKey: axis, axisIndex: AXIS_INDEX[axis] ?? 1, startRot, startSpin, rotMode: state.rotMode, spinSpace, rotSpace, u, v, startAngle };
    setDragAxisHighlight();
    controls.enabled = false;
    return;
  }
  const gname = beginSelectionTransform(() => enterRotate(clientX, clientY, axis));
  if (gname === undefined) return;
  const selParticles = state.particles.filter(p => state.selected.has(p.id));
  const T = Math.round(state.time);
  const startSpin = gname ? spinVectorAt(gname, T) : [0, 0, 0];
  const spinSpace = (gname && state.rotMode === 'spin') ? ownerSpinSpace(gname) : 'world';
  const rotSpace = (gname && state.rotMode === 'orbit') ? ownerRotSpace(gname) : 'world';
  const c = gname
    ? (state.rotMode === 'orbit' ? orbitCenterAt(gname, state.time) : ownerCurrentCentroid(gname, 'pos'))
    : (state.rotMode === 'orbit' && selParticles.length === 1 ? orbitCenterAt(selParticles[0].id, state.time) : selectionCentroid());
  const localAxis = (gname && state.rotMode === 'spin' && spinSpace === 'local') || (gname && state.rotMode === 'orbit' && rotSpace === 'local');
  const axisWorld = localAxis
    ? mat3VecArray(spinMatrix(startSpin, spinSpace), AXIS_VECTORS[axis])
    : AXIS_VECTORS[axis];
  const { axArr, u, v } = rotationBasis(axis, axisWorld);
  const p0 = rayOnAxisPlane(clientX, clientY, axArr, c);
  const startAngle = p0 ? angleInBasis(p0, c, u, v) : 0;
  const origins = snapshotSelection(p => currentVisual(p).pos.slice());
  if (gname) {
    const startRot = groupRotationValueAt(gname, T);
    modal = {
      type: 'group-rotate', gname, centroid: c, axis: axArr, axisKey: axis,
      axisIndex: AXIS_INDEX[axis] ?? 1, startRot, startSpin, rotMode: state.rotMode, spinSpace, rotSpace,
      origins, u, v, startAngle,
    };
  } else {
    const startRots = new Map();
    for (const id of selectedMemberIds()) startRots.set(id, rotVectorAt(id, Math.round(state.time)));
    modal = {
      type: 'rotate', origins, centroid: c, axis: axArr, axisKey: axis,
      axisIndex: AXIS_INDEX[axis] ?? 1, rotMode: state.rotMode, u, v, startAngle, startRots,
    };
  }
  setDragAxisHighlight();
  controls.enabled = false;
}

// —— 视图旋转（外部白色圆环：绕视线方向旋转） ——

export function viewAxisOf(c) {
  // 视线轴：从选中对象指向摄像头（摄像头相对于选中对象的轴），白圈绕该轴旋转
  const v = [camera.position.x - c[0], camera.position.y - c[1], camera.position.z - c[2]];
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function screenAngleAt(clientX, clientY, centroid) {
  const s = projectToScreen(centroid[0], centroid[1], centroid[2]);
  const rect = renderer.domElement.getBoundingClientRect();
  // 统一到画布本地坐标（projectToScreen 返回相对 rect 的坐标，client 是页面坐标）
  return Math.atan2(clientY - rect.top - s.y, clientX - rect.left - s.x);
}

// 绕世界轴 axis（单位向量）旋转 angle（弧度），复合到 startRot（度）。
// 使用四元数增量累积，避免欧拉 gimbal lock 导致 Y=90° 附近值跳变。
// rot 轨道为 extrinsic XYZ（先绕 X、再绕 Y、再绕 Z，等价 THREE.Euler 'ZYX'）。
// 提取欧拉后选与 startRot 数值连续的等价表示：越过 ±90° 时其它分量不再翻转 ±180。
export function applyWorldRotation(startRot, axis, angle) {
  const qBase = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(startRot[0] * DEG2RAD, startRot[1] * DEG2RAD, startRot[2] * DEG2RAD, 'ZYX'));
  const qDelta = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(axis[0], axis[1], axis[2]), angle);
  const qNew = qDelta.multiply(qBase); // 世界轴旋转在左侧乘
  const eNew = new THREE.Euler().setFromQuaternion(qNew, 'ZYX');
  return eulerNearPrevDeg([eNew.x * RAD2DEG, eNew.y * RAD2DEG, eNew.z * RAD2DEG], startRot);
}

// 自转欧拉角（度）→ THREE.Quaternion（space: 'world' | 'local'）。
export function spinQuaternion(deg, space) {
  const M = spinMatrix(deg, space);
  const m4 = new THREE.Matrix4().set(
    M.m[0][0], M.m[0][1], M.m[0][2], 0,
    M.m[1][0], M.m[1][1], M.m[1][2], 0,
    M.m[2][0], M.m[2][1], M.m[2][2], 0,
    0, 0, 0, 1,
  );
  return new THREE.Quaternion().setFromRotationMatrix(m4);
}

export function enterViewRotate(clientX, clientY) {
  // 摄像机：白环绕「目标 → 摄像机」视线方向公转（与普通对象一致）
  const cam = selectedCameraForRotate();
  if (cam && state.tool === 'rotate') {
    pushUndo();
    const pose = cameraPoseAt(cam.id, state.time);
    if (!pose) return;
    const c = pose.target;
    const T = Math.round(state.time);
    const startRot = rotVectorAt('c:' + cam.id, T);
    const rotSpace = cam.rotSpace === 'world' ? 'world' : 'local';
    // 拖动期间冻结朝向与环半径（与轴环拖拽一致）
    const startQ = camOrientationQuaternion(cam.id, state.time) || new THREE.Quaternion();
    const startDist = Math.hypot(pose.pos[0] - c[0], pose.pos[1] - c[1], pose.pos[2] - c[2]);
    modal = { type: 'camera-view-rotate', camId: cam.id, centroid: c, view: true, lookAxis: viewAxisOf(c), startRot, rotSpace, startQ, startDist, angle: 0, lastAngle: screenAngleAt(clientX, clientY, c) };
    controls.enabled = false;
    return;
  }
  const fx = getFunction(state.selectedFunction);
  if (fx) {
    pushUndo();
    const { T, startRot, startSpin, spinSpace, rotSpace } = fxSpinSnapshot(fx);
    const c = state.rotMode === 'orbit'
      ? orbitCenterAt('f:' + fx.id, state.time)
      : fxCurrentPos(fx.id, T);
    modal = { type: 'fx-view-rotate', fxId: fx.id, centroid: c, view: true, lookAxis: viewAxisOf(c), startRot, startSpin, rotMode: state.rotMode, spinSpace, rotSpace, angle: 0, lastAngle: screenAngleAt(clientX, clientY, c) };
    controls.enabled = false;
    return;
  }
  const gname = beginSelectionTransform(() => enterViewRotate(clientX, clientY));
  if (gname === undefined) return;
  const selParticles = state.particles.filter(p => state.selected.has(p.id));
  const c = gname
    ? (state.rotMode === 'orbit' ? orbitCenterAt(gname, state.time) : ownerCurrentCentroid(gname, 'pos'))
    : (state.rotMode === 'orbit' && selParticles.length === 1 ? orbitCenterAt(selParticles[0].id, state.time) : selectionCentroid());
  const origins = snapshotSelection(p => currentVisual(p).pos.slice());
  if (gname) {
    const T = Math.round(state.time);
    const startRot = groupRotationValueAt(gname, T);
    const startSpin = spinVectorAt(gname, T);
    const spinSpace = state.rotMode === 'spin' ? ownerSpinSpace(gname) : 'world';
    const rotSpace = state.rotMode === 'orbit' ? ownerRotSpace(gname) : 'world';
    modal = { type: 'group-view-rotate', gname, centroid: c, view: true, lookAxis: viewAxisOf(c), startRot, startSpin, rotMode: state.rotMode, spinSpace, rotSpace, origins, angle: 0, lastAngle: screenAngleAt(clientX, clientY, c) };
  } else {
    const startRots = new Map();
    for (const id of selectedMemberIds()) startRots.set(id, rotVectorAt(id, Math.round(state.time)));
    modal = { type: 'view-rotate', origins, centroid: c, view: true, lookAxis: viewAxisOf(c), startRots, rotMode: state.rotMode, angle: 0, lastAngle: screenAngleAt(clientX, clientY, c) };
  }
  controls.enabled = false;
}

export function updateViewRotate(clientX, clientY) {
  const m = modal;
  if (!m) return;
  let rawDeg;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    // 键盘输入：直接用输入值，且**不动** m.angle/m.lastAngle——
    // 动了的话删空回到鼠标控制时会从一个漂移过的角度继续累加
    rawDeg = Number(m.__typed);
  } else {
    // Blender trackball：增量累加角度，处理 atan2 的 ±π 跳变，支持连续多圈旋转
    const cur = screenAngleAt(clientX, clientY, m.centroid);
    let delta = cur - m.lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    else if (delta < -Math.PI) delta += Math.PI * 2;
    m.lastAngle = cur;
    m.angle += delta;
    rawDeg = -m.angle * RAD2DEG; // 绕「对象→相机」轴，负角度使对象与拖拽方向一致（顺时针拖 → 顺时针转）
  }
  // Ctrl → 整数度；HUD 显示的度数就是实际写入的度数
  const spec = pushModalHud('rotate', rawDeg, m);
  const angle = spec.value * DEG2RAD;
  const a = m.lookAxis;
  const prop = (m.rotMode === 'spin' && m.type !== 'view-rotate') ? 'spin' : 'rot';
  if (m.type === 'camera-view-rotate') {
    let newRot;
    if (m.rotSpace === 'local') {
      // 拖动期间轴冻结：视线轴变换用按下瞬间的朝向（m.startQ）
      const q = m.startQ || camOrientationQuaternion(m.camId, state.time) || new THREE.Quaternion();
      const localAxis = new THREE.Vector3(a[0], a[1], a[2]).applyQuaternion(q.clone().conjugate());
      newRot = applyLocalOrbitRotationVec(m.startRot, [localAxis.x, localAxis.y, localAxis.z], angle);
    } else {
      newRot = applyWorldRotation(m.startRot, a, angle);
    }
    editRotationVector('c:' + m.camId, 'rot', newRot);
    refreshTimelineTree();
    return;
  }
  if (m.type === 'fx-view-rotate' || m.type === 'group-view-rotate') {
    const base = prop === 'spin' ? m.startSpin : m.startRot;
    let newRot;
    if (prop === 'spin' && m.spinSpace === 'local') {
      const q = spinQuaternion(base, 'local');
      const localAxis = new THREE.Vector3(a[0], a[1], a[2]).applyQuaternion(q.clone().conjugate());
      newRot = applyLocalSpinRotationVec(base, [localAxis.x, localAxis.y, localAxis.z], angle);
    } else if (prop === 'rot' && m.rotSpace === 'local') {
      const spinBase = m.startSpin;
      const q = spinQuaternion(spinBase, m.spinSpace || 'local');
      const localAxis = new THREE.Vector3(a[0], a[1], a[2]).applyQuaternion(q.clone().conjugate());
      newRot = applyLocalOrbitRotationVec(base, [localAxis.x, localAxis.y, localAxis.z], angle);
    } else {
      newRot = applyWorldRotation(base, a, angle);
    }
    editRotationVector(m.type === 'fx-view-rotate' ? 'f:' + m.fxId : m.gname, prop, newRot);
    return;
  }
  // 普通粒子：写各自的公转轨道（绕各自 center、绕视线轴旋转）。
  for (const [id, startRot] of m.startRots) {
    const newRot = applyWorldRotation(startRot, a, angle);
    editRotationVector(id, 'rot', newRot);
  }
}

export function cancelModal() {
  if (!modal) return;
  const m = modal;
  // 新建模态的取消：它没进撤销栈，所以**不能**弹栈（会弹掉别人的快照）。
  // 用进场时记的那份内存快照还原参数/位置就够了，几何上等于「什么都没发生」。
  if (m.type === 'primitive-create') {
    const obj = getObject(m.objId);
    if (obj && m.prev) {
      obj.params = { ...m.prev.params };
      if (obj.transform && m.prev.pos) obj.transform.pos = m.prev.pos.slice();
      invalidateObject(m.objId);
      invalidateObjectPreview();
      rebuildPoints();
    }
    endPrimitiveCreate(m);
    modal = null;
    controls.enabled = true;
    resetWorldAxisState();
    hideModalHud();
    hideAngleDial();
    updateGizmoFrame();
    setGizmoHover(null, null, null, false);
    return;
  }
  if (m.type === 'mesh-knife') setKnifePreview([]);   // 折线预览是覆盖层画的，模态结束必须收掉
  endPrimitiveCreate(m);                              // 新建模态：还原物体可见性 + 收起线框
  modeSyncGuard = true;   // restore() 会改选中 → 可能发模式通知，别把自己收掉
  modal = null;
  controls.enabled = true;
  resetWorldAxisState();
  hideModalHud();
  hideAngleDial();
  if (undoStack.length > 0) restore(undoStack.pop());
  updateGizmoFrame(); // 恢复圆环/视图环显示
  setGizmoHover(null, null, null, false); // 恢复拖拽高亮为基色
  modeSyncGuard = false;
}

export function confirmModal() {
  const m = modal;
  modeSyncGuard = true;   // 下面会 setElementMode/selectElements（会发模式通知），别把自己收掉
  // 算子模态确认后：把刚生成的面/边选中（Blender 的算子也是这个行为），
  // 这样「挤出 → 立刻再挤出」不用重新点一次。
  if (m && m.type === 'mesh-op' && m.lastIds && m.lastIds.length) {
    setElementMode(m.lastMode || 'face');
    selectElements(m.lastIds);
  } else if (m && m.type === 'mesh-loopcut' && m.lastEdges && m.lastEdges.length) {
    setElementMode('edge');
    selectElements(m.lastEdges);
  }
  // 一次都没调过参数的算子模态：进模态时推的快照与当前状态一模一样，留着会让
  // 第一次 Ctrl+Z「什么都没发生」（与「点一下建图元」那条路同源的坑）。
  if (m && (m.type === 'mesh-op' || m.type === 'mesh-loopcut' || m.type === 'mesh-knife') && !m.applied) popUndo();
  endPrimitiveCreate(m);   // 新建模态：还原物体可见性 + 收起线框
  if (m && m.type === 'mesh-knife') setKnifePreview([]);   // 切完把预览线收掉
  modal = null;
  modeSyncGuard = false;
  controls.enabled = true;
  resetWorldAxisState();
  hideModalHud();
  hideAngleDial();
  updateGizmoFrame();
  setGizmoHover(null, null, null, false); // 恢复拖拽高亮为基色
}

// 面移动器：面法线方向 + 面内两轴
export const FACE_PLANES = {
  XY: { dir: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  XZ: { dir: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  YZ: { dir: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
};

// 按 modal 计算世界位移 delta（x/y/z）：面移动器用面法线平面，轴/自由移动用过质心、垂直视线的平面
export function grabDelta(clientX, clientY, m) {
  if (m.face) {
    // 面移动器：在「过质心、法线=面法线」的平面上求交，取面内两轴的位移
    const def = FACE_PLANES[m.face];
    const p = rayOnAxisPlane(clientX, clientY, def.dir, m.centroid);
    if (!p) return null;
    if (!m.faceStart) m.faceStart = { x: p.x, y: p.y, z: p.z };
    const rx = p.x - m.faceStart.x, ry = p.y - m.faceStart.y, rz = p.z - m.faceStart.z;
    const du = rx * def.u[0] + ry * def.u[1] + rz * def.u[2];
    const dv = rx * def.v[0] + ry * def.v[1] + rz * def.v[2];
    return [
      du * def.u[0] + dv * def.v[0],
      du * def.u[1] + dv * def.v[1],
      du * def.u[2] + dv * def.v[2],
    ];
  }
  // 轴/自由移动：首次移动锁定起点（位移从 0 起，按下瞬间无跳变），
  // 之后取相对位移；单轴约束投影到对应世界轴。
  const p = rayOnViewPlane(clientX, clientY, m.centroid);
  if (!p) return null;
  if (!m.grabStart) { m.grabStart = { x: p.x, y: p.y, z: p.z }; return null; }
  const dx = p.x - m.grabStart.x, dy = p.y - m.grabStart.y, dz = p.z - m.grabStart.z;
  if (!m.axis) return [dx, dy, dz];
  const a = AXIS_VECTORS[m.axis];
  const d = dx * a[0] + dy * a[1] + dz * a[2];
  return [a[0] * d, a[1] * d, a[2] * d];
}

export function updateGrab(clientX, clientY) {
  const m = modal;
  if (!m || (m.type !== 'grab' && m.type !== 'fx-grab' && m.type !== 'camera-grab')) return;
  const fxMode = m.type === 'fx-grab';
  const typed = m.__typed != null && Number.isFinite(Number(m.__typed));
  let d;
  if (typed) {
    // 键盘输入：鼠标不再影响数值，方向取自进入输入态时的拖动方向
    d = typedMoveDelta(m, Number(m.__typed));
  } else {
    const delta = grabDelta(clientX, clientY, m);
    if (!delta) return;
    m.__lastDelta = delta;
    // 吸附发生在**位移**上（不是每个粒子的绝对坐标）：这样 HUD 上的读数就是真正写进去的数，
    // 而且多选时所有点位移一致（Blender 的 Ctrl 拖动也是这个语义）。
    const axisVec = m.axis ? AXIS_VECTORS[m.axis] : null;
    const shown = axisVec
      ? delta[0] * axisVec[0] + delta[1] * axisVec[1] + delta[2] * axisVec[2]
      : Math.hypot(delta[0], delta[1], delta[2]);
    const spec = pushModalHud('move', shown, m);
    const k = spec.snapped && shown !== 0 ? spec.value / shown : 1;
    d = [delta[0] * k, delta[1] * k, delta[2] * k];
  }
  if (typed) pushModalHud('move', Number(m.__typed), m);
  if (m.type === 'camera-grab') {
    const t = Math.round(state.time);
    ['x', 'y', 'z'].forEach((comp, i) => {
      editValueAtPlayheadInner('c:' + m.camId, 'pos', comp, m.startPos[i] + d[i], t);
    });
    rebuildPoints();
    refreshTimelineTree();
    return;
  }
  if (fxMode) {
    const base = m.startDelta || [0, 0, 0];
    const nd = [base[0] + d[0], base[1] + d[1], base[2] + d[2]];
    // prevDelta = 上一次写入的增量：editOwnerPosMove 拿差值做增量平移，
    // 传 startDelta 会让累计位移被反复叠加（轻微拖动即飞出）。
    const prev = m.prevDelta || base;
    editOwnerPosMove('f:' + m.fxId, nd, prev);
    m.prevDelta = nd.slice();
  } else if (m.groupName) {
    const base = m.startDelta || [0, 0, 0];
    const nd = [base[0] + d[0], base[1] + d[1], base[2] + d[2]];
    const prev = m.prevDelta || base;
    editOwnerPosMove(m.groupName, nd, prev);
    m.prevDelta = nd.slice();
  } else {
    editParticles([...m.origins].map(([id, orig]) => [id, [orig[0] + d[0], orig[1] + d[1], orig[2] + d[2]]]), 'pos');
  }
}

/** 各轴的缩放倍数：`axes` 为空 = 等比；否则只缩被约束的轴（面手柄是两个轴） */
function scaleAxesFrom(m, factor) {
  const out = [1, 1, 1];
  for (let i = 0; i < 3; i++) {
    if (m.axes && m.axes.length && !m.axes.some(ax => AXIS_INDEX[ax] === i)) continue;
    out[i] = factor;
  }
  return out;
}

export function updateScale(clientX, clientY) {
  const m = modal;
  if (!m || (m.type !== 'scale' && m.type !== 'fx-scale')) return;
  let factor;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    factor = Number(m.__typed);
  } else if (m.handle && m.probe) {
    factor = probeValue(m.probe, clientX, clientY) / m.startProbe;
    if (!Number.isFinite(factor) || factor <= 0) factor = 0.01;
    factor = Math.max(0.01, factor);
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  } else {
    factor = Math.max(0.02, 1 + (clientX - m.startClient.x) * 0.01);
    // 吸附作用在**倍数**上：HUD 显示的倍数就是写进去的倍数
    factor = snapScale(factor, { ctrl: snapHeld(), shift: shiftHeld }).value;
  }
  pushModalHud('scale', factor, m);
  const k = scaleAxesFrom(m, factor);
  if (m.type === 'fx-scale') {
    const s = m.startScale;
    editScaleVector('f:' + m.fxId, [Math.max(0.02, s * k[0]), Math.max(0.02, s * k[1]), Math.max(0.02, s * k[2])]);
    return;
  }
  if (m.groupName) {
    const base = m.startScale || [1, 1, 1];
    const ns = base.map((v, i) => Math.max(0.02, v * k[i]));
    editScaleVector(m.groupName, ns);
    return;
  }
  editParticles([...m.origins].map(([id, orig]) => [id, [orig[0] * k[0], orig[1] * k[1], orig[2] * k[2]]]), 'scl');
}

export function updateRotate(clientX, clientY) {
  const m = modal;
  if (!m || (m.type !== 'rotate' && m.type !== 'group-rotate' && m.type !== 'fx-rotate' && m.type !== 'camera-rotate')) return;
  let rawDeg;
  if (m.__typed != null && Number.isFinite(Number(m.__typed))) {
    rawDeg = Number(m.__typed);
  } else {
    const p1 = rayOnAxisPlane(clientX, clientY, m.axis, m.centroid);
    if (!p1) return;
    rawDeg = (angleInBasis(p1, m.centroid, m.u, m.v) - m.startAngle) * RAD2DEG;
  }
  // Ctrl → 整数度（用户要求的语义）；HUD 与写入共用这一个值
  const spec = pushModalHud('rotate', rawDeg, m);
  const angle = spec.value * DEG2RAD;
  const prop = (m.rotMode === 'spin' && m.type !== 'rotate') ? 'spin' : 'rot'; // 普通粒子只有公转
  if (m.type === 'camera-rotate') {
    // 摄像机公转：写 rot 轨道（局部=绕自身朝向轴合成；世界=对应分量累加）
    const newRot = m.rotSpace === 'local'
      ? applyLocalOrbitRotation(m.startRot, m.axisKey, angle)
      : (() => { const r = m.startRot.slice(); r[m.axisIndex] += angle * RAD2DEG; return r; })();
    editRotationVector('c:' + m.camId, 'rot', newRot);
    refreshTimelineTree();
    return;
  }
  if (m.type === 'fx-rotate' || m.type === 'group-rotate') {
    const base = prop === 'spin' ? m.startSpin : m.startRot;
    let newRot;
    if (prop === 'spin' && m.spinSpace === 'local') {
      newRot = applyLocalSpinRotation(base, m.axisKey, angle);
    } else if (prop === 'rot' && m.rotSpace === 'local') {
      newRot = applyLocalOrbitRotation(base, m.axisKey, angle);
    } else {
      newRot = base.slice();
      newRot[m.axisIndex] += angle * RAD2DEG;
    }
    editRotationVector(m.type === 'fx-rotate' ? 'f:' + m.fxId : m.gname, prop, newRot);
    return;
  }
  // 普通粒子：写各自的公转轨道（绕各自 center 旋转），不再直接改位置。
  for (const [id, startRot] of m.startRots) {
    const newRot = startRot.slice();
    newRot[m.axisIndex] += angle * RAD2DEG;
    editRotationVector(id, 'rot', newRot);
  }
}

export function deleteSelected() {
  // 函数对象优先：直接删除整个函数对象及其派生粒子
  if (state.selectedFunction) {
    deleteFunctionObject(state.selectedFunction);
    return;
  }
  if (state.selectedGroup) {
    deleteGroup(state.selectedGroup);
    return;
  }
  if (state.selectedText) {
    const tx = state.texts.find(x => x.id === state.selectedText);
    if (tx) import('../ui/text-tool.js').then(({ deleteTextObjectUI }) => deleteTextObjectUI(tx));
    return;
  }
  if (state.selected.size === 0) return;
  pushUndo();
  for (const id of state.selected) {
    const p = getParticle(id);
    if (isDerivedParticle(p)) continue; // 派生粒子不可单独删除
    const idx = state.particles.findIndex(x => x.id === id);
    if (idx >= 0) state.particles.splice(idx, 1);
    state.tracks = state.tracks.filter(tr => !tr.ids.includes(id));
  }
  for (const g in state.groups) {
    state.groups[g] = state.groups[g].filter(id => state.particles.some(p => p.id === id));
    if (state.groups[g].length === 0) removeGroupAndTracks(g);
  }
  state.selected.clear();
  state.selectedGroup = null;
  state.selectedFunction = null;
  rebuildPoints();
}

export function selectAll() {
  // 文字粒子归文字对象：全选不包括文字粒子（文字对象走时间轴文字行选择）
  const loose = state.particles.filter(p => {
    for (const tx of state.texts) {
      for (const c of tx.chars || []) if (c.particles.includes(p.id)) return false;
    }
    return true;
  });
  if (state.selected.size === loose.length && loose.length > 0) state.selected.clear();
  else state.selected = new Set(loose.map(p => p.id));
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedText = null;
  state.selectedCamera = null; // 选中其他对象即取消摄像机选中
  rebuildPoints();
  syncSelectionClasses();
}

export let clipboard = null;
export function copySelected() {
  const txtId = state.selectedText;
  if (txtId) {
    const tx = state.texts.find(x => x.id === txtId);
    if (!tx) return;
    const members = [];
    for (const c of tx.chars || []) for (const id of c.particles || []) {
      const p = getParticle(id);
      if (p) members.push(p);
    }
    const memberIds = new Set(members.map(m => m.id));
    const items = members.map(p => ({
      id: p.id, color: p.color.slice(), scale: (p.scale || [1, 1, 1]).slice(), glow: p.glow,
      lightLevel: p.lightLevel, pos: currentVisual(p).pos.slice(), vel: (p.vel || [0, 0, 0]).slice(),
      st: p.st, life: p.life, billboard: p.billboard == null ? true : !!p.billboard, spinSpace: p.spinSpace || 'local',
    }));
    const tracks = state.tracks
      .filter(tr => tr.ids.some(id => id === 't:' + txtId || memberIds.has(id)))
      .map(tr => ({ pr: tr.pr, m: tr.m, ids: tr.ids.slice(), kf: tr.kf.map(k => [k[0], k[1], k[2]]) }));
    clipboard = {
      type: 'text', textId: txtId,
      style: {
        text: tx.text, font: tx.font, fontSize: tx.fontSize, weight: tx.weight, italic: tx.italic,
        color: (tx.color || [1, 1, 1, 1]).slice(), strokeColor: tx.strokeColor ? tx.strokeColor.slice() : null,
        strokeWidth: tx.strokeWidth, align: tx.align, lineHeight: tx.lineHeight, letterSpacing: tx.letterSpacing,
        spinSpace: tx.spinSpace, rotSpace: tx.rotSpace, billboard: tx.billboard,
      },
      plane: tx.plane || 'XZ', st: tx.st || 0, life: tx.life,
      items, tracks,
      chars: (tx.chars || []).map(c => ({
        index: c.index, code: c.code,
        pos: (c.pos || [0, 0, 0]).slice(), size: (c.size || [0.2, 0.2]).slice(),
        particles: (c.particles || []).slice(),
      })),
    };
    return;
  }
  const gname = selectedGroupName();
  if (gname) {
    const members = (state.groups[gname] || []).map(getParticle).filter(Boolean);
    if (members.length === 0) return;
    const memberIds = new Set(members.map(m => m.id));
    const items = members.map(p => ({
      id: p.id, color: p.color.slice(), scale: (p.scale || [1, 1, 1]).slice(), glow: p.glow,
      lightLevel: p.lightLevel, pos: currentVisual(p).pos.slice(), vel: (p.vel || [0, 0, 0]).slice(),
    }));
    const tracks = state.tracks
      .filter(tr => tr.ids.some(id => id === 'g:' + gname || memberIds.has(id)))
      .map(tr => ({ pr: tr.pr, m: tr.m, ids: tr.ids.slice(), kf: tr.kf.map(k => [k[0], k[1], k[2]]) }));
    clipboard = { type: 'group', groupName: gname, items, tracks };
    return;
  }
  const sel = currentSelected();
  if (sel.length === 0) return;
  clipboard = {
    type: 'particles',
    items: sel.map(p => ({
      id: p.id, color: p.color.slice(), scale: (p.scale || [1, 1, 1]).slice(), glow: p.glow,
      lightLevel: p.lightLevel, pos: currentVisual(p).pos.slice(), vel: (p.vel || [0, 0, 0]).slice(),
    })),
  };
}
export function pasteClipboard() {
  if (!clipboard || !clipboard.items || clipboard.items.length === 0) {
    if (clipboard && clipboard.type === 'text') {
      // 文字对象成员为空（如生成失败的空记录）时也允许粘贴出空文字对象
      pushUndo();
      const tx = buildTextObject({ ...clipboard.style, st: clipboard.st, life: clipboard.life });
      tx.life = clipboard.life;
      tx.plane = clipboard.plane || 'XZ';
      tx.chars = [];
      selectTextObject(tx.id);
      rebuildPoints();
      syncSelectionClasses();
      refreshTimelineTree(true);
    }
    return;
  }
  pushUndo();
  if (clipboard.type === 'text') {
    const idMap = {};
    for (const item of clipboard.items) {
      const p = addParticle({
        color: item.color.slice(), scale: item.scale.slice(), glow: item.glow,
        lightLevel: item.lightLevel, pos: [item.pos[0] + 1, item.pos[1], item.pos[2] + 1], vel: item.vel.slice(),
        st: item.st, life: item.life, billboard: item.billboard, spinSpace: item.spinSpace,
      });
      idMap[item.id] = p.id;
    }
    const tx = buildTextObject({ ...clipboard.style, st: clipboard.st, life: clipboard.life });
    tx.life = clipboard.life; // 保留 -1（无限）语义
    tx.plane = clipboard.plane || 'XZ';
    tx.chars = (clipboard.chars || []).map(c => ({
      index: c.index, code: c.code,
      pos: [(c.pos || [0, 0, 0])[0] + 1, (c.pos || [0, 0, 0])[1], (c.pos || [0, 0, 0])[2] + 1],
      size: (c.size || [0.2, 0.2]).slice(),
      particles: (c.particles || []).map(id => idMap[id]).filter(Boolean),
    }));
    for (const tr of clipboard.tracks) {
      state.tracks.push({
        pr: tr.pr, m: tr.m,
        ids: tr.ids.map(id => id === 't:' + clipboard.textId ? 't:' + tx.id : (idMap[id] || id)),
        kf: tr.kf.map(k => [k[0], k[1], k[2]]),
      });
    }
    selectTextObject(tx.id);
    rebuildPoints();
    syncSelectionClasses();
    refreshTimelineTree(true);
    return;
  }
  const idMap = {};
  const newIds = [];
  for (const item of clipboard.items) {
    const p = addParticle({
      color: item.color.slice(), scale: item.scale.slice(), glow: item.glow,
      lightLevel: item.lightLevel, pos: [item.pos[0] + 1, item.pos[1], item.pos[2] + 1], vel: item.vel.slice(),
    });
    idMap[item.id] = p.id;
    newIds.push(p.id);
  }
  if (clipboard.type === 'group') {
    const newGroupName = nextGroupName();
    state.groups[newGroupName] = newIds.slice();
    for (const tr of clipboard.tracks) {
      state.tracks.push({
        pr: tr.pr, m: tr.m,
        ids: tr.ids.map(id => id.startsWith('g:') ? 'g:' + newGroupName : (idMap[id] || id)),
        kf: tr.kf.map(k => [k[0], k[1], k[2]]),
      });
    }
    state.selectedGroup = newGroupName;
    state.selectedFunction = null;
    state.selectedCamera = null; // 粘贴后选中新对象，取消摄像机选中
  } else {
    state.selectedGroup = null;
    state.selectedFunction = null;
    state.selectedCamera = null;
  }
  state.selected = new Set(newIds);
  rebuildPoints();
  syncSelectionClasses();
}

export function raycastGizmoMeshes(clientX, clientY, meshes) {
  if (!meshes || meshes.length === 0) return [];
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  return raycaster.intersectObjects(meshes, false);
}

const GIZMO_AXIS_HIT_PX = AXIS_HIT_PX; // 移动箭头命中宽度（屏幕像素，与 gizmo 几何同源）

export function hitGizmoAxis(clientX, clientY) {
  if (!gizmoGroup.visible) return null;
  // 使用 gizmo 实际显示位置（函数对象在 center，粒子/组在质心），与 updateGizmo 一致
  const c = [gizmoGroup.position.x, gizmoGroup.position.y, gizmoGroup.position.z];
  const rect = renderer.domElement.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  const scale = gizmoGroup.scale.x || 1;
  // 箭头长度随工具变化（变换工具下锥头悬空在 1.22 处），命中段必须跟着走，
  // 否则「看到的箭头」和「点得到的区域」会错位。
  const hitLen = ARROW_HIT_LEN[state.tool] || 1.06;
  let bestAxis = null, bestDist = Infinity;
  for (const [axis, v] of Object.entries(AXIS_VECTORS)) {
    // 世界坐标系（局部坐标系已移除）：直接用世界轴向量做命中检测。
    // 取屏幕距离最近的轴，避免斜视时多轴投影重叠、先遍历到的轴抢到命中。
    const s = projectToScreen(c[0], c[1], c[2]);
    const e = projectToScreen(c[0] + v[0] * hitLen * scale, c[1] + v[1] * hitLen * scale, c[2] + v[2] * hitLen * scale);
    const d = distToSegment(px, py, s.x, s.y, e.x, e.y);
    if (d < bestDist) { bestDist = d; bestAxis = axis; }
  }
  return bestDist <= GIZMO_AXIS_HIT_PX ? bestAxis : null;
}

// 命中缩放的轴手柄（小方块）。用射线求交而不是屏幕距离：方块有明确的体积，
// 而且它与移动箭头的锥头在屏幕上是两处，靠距离判定会互相抢。
export function hitGizmoScaleAxis(clientX, clientY) {
  if (!gizmoGroup.visible) return null;
  const targets = Object.values(gizmoScaleHandles).filter(h => h.group.visible).map(h => h.cube);
  if (targets.length === 0) return null;
  const hits = raycastGizmoMeshes(clientX, clientY, targets);
  return hits.length ? hits[0].object.parent.name : null;
}

// 命中「面手柄」：**两套面块一起判**（移动的面移动器 + 缩放的面手柄），因为「变换」工具下
// 两者同时显示。射线求交天然按距离排序，靠内的缩放手柄会先被命中——正是想要的行为。
// 返回 `{ mode:'scale'|'move', face:'XY'|'XZ'|'YZ' }`。
export function hitGizmoFaceAny(clientX, clientY) {
  if (!gizmoGroup.visible) return null;
  const scaleTargets = Object.values(gizmoScalePlanes).filter(p => p.visible);
  const moveTargets = Object.values(gizmoFaces).filter(f => f.visible);
  const targets = [...scaleTargets, ...moveTargets];
  if (targets.length === 0) return null;
  const hits = raycastGizmoMeshes(clientX, clientY, targets);
  if (!hits.length) return null;
  const obj = hits[0].object;
  return obj.userData.scalePlane
    ? { mode: 'scale', face: obj.userData.face }
    : { mode: 'move', face: obj.userData.face };
}

// 鼠标到轴环的最小距离 + 命中的轴（null 表示未命中）。
// 解析法：把鼠标射线与「过中心、法线为轴」的平面求交，取交点到中心距离与环半径的差，
// 换算成屏幕像素；命中须落在当前可见的环段上。比「逐段取中点」更精确，
// 摄像机公转的大半径环（段中点屏幕间距远大于命中阈值）也能稳定命中。
export function ringHitInfo(clientX, clientY) {
  if (!gizmoGroup.visible) return null;
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const c = gizmoGroup.position;
  const scale = gizmoGroup.scale.x || 1;
  const radius = RING_RADIUS * scale;
  const rotQ = gizmoRotateGroup.quaternion;
  const invQ = new THREE.Quaternion().copy(rotQ).invert();
  const viewDir = camera.getWorldDirection(new THREE.Vector3());
  let bestAxis = null, bestDist = Infinity;
  for (const ax of ['X', 'Y', 'Z']) {
    const n = new THREE.Vector3().fromArray(RING_NORMALS[ax]).applyQuaternion(rotQ);
    const plane = new THREE.Plane(n, -n.dot(c));
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, hit)) continue;
    const d = hit.sub(c);
    const worldDist = Math.abs(d.length() - radius);
    const hitDepth = Math.max(0.5, hit.clone().sub(camera.position).dot(viewDir));
    const screenDist = worldDist * focalLengthPx() / hitDepth;
    if (screenDist >= bestDist) continue;
    // 最近环段方向（环局部坐标）：用段 0 中点方向 + 轴法线构造平面内正交基
    const dLocal = d.clone().applyQuaternion(invQ).normalize();
    const nLocal = new THREE.Vector3().fromArray(RING_NORMALS[ax]);
    const e1 = gizmoRingSegDirs[ax][0];
    const e2 = new THREE.Vector3().crossVectors(nLocal, e1);
    let ang = Math.atan2(dLocal.dot(e2), dLocal.dot(e1));
    if (ang < 0) ang += Math.PI * 2;
    const idx = Math.floor(ang / RING_SEG_ARC) % RING_SEGMENTS;
    const seg = gizmoRingSegs[ax][idx];
    if (!seg || !seg.visible) continue;
    bestDist = screenDist;
    bestAxis = ax;
  }
  return bestAxis ? { axis: bestAxis, dist: bestDist } : null;
}

// 命中面移动器（三轴之间的矩形）
export function hitGizmoFace(clientX, clientY) {
  if (!gizmoGroup.visible) return null;
  const targets = Object.values(gizmoFaces).filter(f => f.visible);
  if (targets.length === 0) return null;
  const hits = raycastGizmoMeshes(clientX, clientY, targets);
  return hits.length ? hits[0].object.userData.face : null;
}

// 鼠标到白圈投影圆的距离（Infinity 表示未命中）
export function viewRingDistance(clientX, clientY) {
  if (!gizmoGroup.visible || !gizmoViewRing.visible) return Infinity;
  const c = gizmoGroup.position;
  const rect = renderer.domElement.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  const scale = gizmoGroup.scale.x || 1;
  const center = projectToScreen(c.x, c.y, c.z);
  // 白圈正对相机，屏幕半径 = 0.62 * scale * focal / depth（精确，不随视角漂移）
  const viewDir = camera.getWorldDirection(new THREE.Vector3());
  const toCam = new THREE.Vector3(c.x - camera.position.x, c.y - camera.position.y, c.z - camera.position.z);
  const depth = Math.max(0.5, toCam.dot(viewDir));
  const r = VIEW_RING_RADIUS * scale * focalLengthPx() / depth;
  return Math.abs(Math.hypot(px - center.x, py - center.y) - r);
}

// 三轴语义色（箭头/面移动器/提示线用）：与旋转环同源，色值只在 core/palette.js 定义；
// getter 实时取值，主题切换后不留旧色。
export const AXIS_COLORS = {
  get X() { return AXIS_RING_COLORS.X; },
  get Y() { return AXIS_RING_COLORS.Y; },
  get Z() { return AXIS_RING_COLORS.Z; },
};
// 悬停时变亮，使用白色 30% 混合
export function hoverColor(c) { return new THREE.Color(c).lerp(new THREE.Color(1, 1, 1), 0.3); }
/**
 * gizmo 悬停高亮。`ho` 是可选的缩放高亮规格：`{ axis, face }`。
 * 分成两处状态是因为「变换」工具下移动箭头与缩放手柄同时存在，悬停它们要能分别高亮。
 */
export function setGizmoHover(arrowAxis, ringAxis, faceKey, viewRingHover, ho) {
  if (!gizmoGroup.visible) return;
  const scaleAxis = ho && ho.axis ? ho.axis : null;
  const scaleFace = ho && ho.face ? ho.face : null;
  for (const ax of ['X', 'Y', 'Z']) {
    const col = ringAxis === ax ? hoverColor(AXIS_RING_COLORS[ax]) : AXIS_RING_COLORS[ax];
    for (const seg of gizmoRingSegs[ax]) if (seg.visible) seg.material.color.set(col);
  }
  setMatColor(gizmoViewRing.material, viewRingHover ? paletteNum('accent') : paletteNum('text'));
  for (const [ax, a] of Object.entries(gizmoArrows)) {
    const col = (arrowAxis === ax || scaleAxis === ax) ? hoverColor(AXIS_COLORS[ax]) : AXIS_COLORS[ax];
    setMatColor(a.shaft.material, col);
    a.head.material.color.set(col);
  }
  for (const [ax, h] of Object.entries(gizmoScaleHandles)) {
    setMatColor(h.cube.material, scaleAxis === ax ? hoverColor(AXIS_COLORS[ax]) : AXIS_COLORS[ax]);
  }
  for (const [name, f] of Object.entries(gizmoFaces)) {
    f.material.color.set(faceKey === name ? hoverColor(GIZMO_FACE_DEFS[name].color) : GIZMO_FACE_DEFS[name].color);
    f.material.opacity = faceKey === name ? 0.95 : 0.8;
  }
  for (const [name, p] of Object.entries(gizmoScalePlanes)) {
    const col = GIZMO_SCALE_PLANE_DEFS[name].color;
    p.material.color.set(scaleFace === name ? hoverColor(col) : col);
    p.material.opacity = scaleFace === name ? 0.95 : 0.85;
  }
}

// 拖拽时：底部世界三轴中对应的轴显示并高亮（Y 轴默认隐藏，操作 Y 时才显示）
export function setDragAxisHighlight() {
  // 操作轴提示线由 updateGizmoFrame 在中心显示
  resetWorldAxisState();
}

// —— 「添加」菜单里需要落到世界坐标的两种新建（摄像机 / 文字）——
//
// 它们以前是**两种视口工具**（点一下放一个）；现在改成「添加」菜单（Shift+A）里的条目，
// 与 Blender 一致——摄像机/文字在 Blender 里也是「添加物体」，不是工具。
// 落点取**视图平面的锚点**（= 轨道枢轴 controls.target）：没有 3D 光标可用，
// 而枢轴一定是用户此刻正在看的地方，放上去必定可见（与绘制工具的落点习惯一致）。
/** 当前视线方向（世界坐标，已归一化）：切割算子的平面法线用它。
 *  注入给 object-actions，避免那边为了一个方向去静态引 scene.js。 */
function viewDirForKnife() {
  const d = camera.getWorldDirection(new THREE.Vector3());
  return [d.x, d.y, d.z];
}

/** 把视线方向注入给算子层（init 时调一次） */
export function wireMeshOpViews() {
  void import('../ui/object-actions.js').then(m => m.setViewDirProvider(viewDirForKnife)).catch(() => {});
}

export function addCameraAtViewCenter() {
  const pt = viewToWorld(0, 0);
  pushUndo();
  const cam = createCameraAt({ x: pt[0], y: pt[1], z: pt[2] }, nextCameraId(), nextCameraName());
  state.cameras.push(cam);
  refreshCameraTabs();
  refreshTimelineTree();
  return cam;
}

export function addTextAtViewCenter() {
  const pt = viewToWorld(0, 0);
  // 动态 import：text-tool 反过来静态引了本模块的 selectTextObject，静态互引会成环
  void import('../ui/text-tool.js').then(({ openTextCreate }) => openTextCreate(pt)).catch(() => {});
}

/** 编辑模式下全选控制点（`A` 键与右键菜单共用同一条路径） */
export function editSelectAll() {
  const obj = modeTarget();
  const ev = obj ? evalObject(obj) : null;
  if (!ev || !ev.sample || !ev.sample.count) return 0;
  selectPointRange(0, ev.sample.count - 1, ev.sample.count);
  return ev.sample.count;
}

// 捕获阶段预判触屏手势：先于 OrbitControls 的 bubble 监听执行。
window.addEventListener('pointerdown', (ev) => {
  if (ev.pointerType !== 'touch' || ev.target !== renderer.domElement) return;
  const multiTouch = activeTouchIds.size > 0;
  const lockedCamera = !!state.activeCamera && state.activeCamera !== DEFAULT_CAMERA_ID;
  activeTouchIds.add(ev.pointerId);
  // 锁定摄像机时视角由关键帧驱动，禁用触屏 OrbitControls；编辑器手势同样不处理。
  const gate = lockedCamera || (!multiTouch && shouldHandleTouch(ev));
  if (gate) {
    gatedTouchIds.add(ev.pointerId);
    controls.enabled = false;
  }
}, true);
window.addEventListener('pointerup', releaseTouch, true);
window.addEventListener('pointercancel', releaseTouch, true);

// 编辑模式下的左键：点选控制点。点空白处清空选择（Shift 保持，方便多选后平移视角）。
// 控制点用物体自己的点序（`objectWorldPoints`，不做预览抽稀），所以选中的下标
// 与 `modes.js` 的点选择是同一套编号。
export function handleEditModeClick(ev) {
  const target = modeTarget();
  if (!target) return false;
  const cloud = objectWorldPoints(target, { timeMs: state.time });
  const idx = pickPointInCloud(cloud.positions, cloud.count, ev.clientX, ev.clientY, 10);
  if (idx < 0) {
    if (!ev.shiftKey) clearPointSelection();
    return true;
  }
  if (ev.shiftKey) togglePoint(idx);
  else if (ev.ctrlKey || ev.metaKey) deselectPoint(idx);
  else selectPoint(idx);
  return true;
}

/** 当前元素模式下**全部**元素的 id 列表（`A` 全选、右键菜单共用） */
function allMeshElementIds() {
  const obj = meshEditTarget();
  if (!obj) return [];
  const m = editableMeshOfObject(obj);
  if (!m) return [];
  const mode = getElementMode();
  if (mode === 'face') return m.faces.map((_, i) => i);
  if (mode === 'edge') return meshEdges(m).map(e => e.key);
  return Array.from({ length: m.positions.length / 3 }, (_, i) => i);
}

renderer.domElement.addEventListener('pointerdown', (ev) => {
  lastMouse.x = ev.clientX; lastMouse.y = ev.clientY;
  const touch = ev.pointerType === 'touch';
  if (touch) {
    // 未标记的触控交给 OrbitControls（旋转/双指平移缩放），本模块不参与。
    if (!gatedTouchIds.has(ev.pointerId)) return;
    ev.preventDefault();
  }
  if (ev.button === 2) {
    // 绘制拖动中右键 = 打断当前笔：阻止后续监听（相机平移等）继续处理这次按下
    if (modal) { ev.stopImmediatePropagation(); rightCancelAt = performance.now(); cancelModal(); }
    renderer.domElement.style.cursor = 'grabbing';
    return;
  }
  if (ev.button === 1) { renderer.domElement.style.cursor = 'grabbing'; return; }
  if (ev.button !== 0) return;
  // 交互式新建：第一相**按下即定锚点**（不是确认），第二相按下 = 确认（§7.3）
  if (modal && modal.type === 'primitive-create') {
    if (modal.phase === 'base') { modal.anchor = null; updatePrimitiveCreate(ev.clientX, ev.clientY); }
    else confirmModal();
    return;
  }
  // 切割折线：左键 = 在网格表面加一个点（不能走下面的「按下即确认」）
  if (modal && modal.type === 'mesh-knife') { addKnifePoint(ev.clientX, ev.clientY); return; }
  if (modal) { confirmModal(); return; }
  // 锁定摄像机时不做点选/框选/工具操作
  if (cameraViewLocked()) return;

  // 待建图元（添加菜单选中的创建工具）：**左键按下才建物体**（§7.3，用户要求）。
  // 必须在工具/编辑模式分支之前——否则「移动」工具会把这次按下解释成拖整个物体。
  if (state.createPrimitive) {
    ev.preventDefault();
    spawnPendingPrimitive(ev.clientX, ev.clientY);
    return;
  }

  // 编辑类模式：左键点中的是**物体内部的控制点**，不是物体/粒子（§7.1）。
  // 必须早于工具分支——否则「移动」工具会把这次点击解释成拖动整个物体。
  if (isEditableMode()) {
    // 雕刻笔刷（§7.1）：**雕刻模式**下按下左键就开始一笔——不需要先选点，按屏幕半径选。
    // 它是模式行为而不是工具：模式层本来就有 sculpt（MODES 里就有），别再往工具列表塞一个同名的。
    if (getMode() === 'sculpt' && ev.button === 0 && !ev.altKey) {
      if (beginSculptStroke(ev.clientX, ev.clientY)) {
        ev.preventDefault();
        return;
      }
    }
    // 拖 gizmo 起变换。作用对象按「有没有可编辑网格」二选一：
    //   有 → 网格元素（enterMesh*，写 obj.editMesh）；没有 → 点云控制点（enterPoint*，写 obj.pins）。
    // 两者是两套下标（见 modes.js），所以必须先判、不能混着调。
    if (pointEditContext() || meshEditContext()) {
      const onMesh = !!meshEditTarget();
      const emMove = state.tool === 'move' || state.tool === 'transform';
      const emRotate = state.tool === 'rotate' || state.tool === 'transform';
      const emScale = state.tool === 'scale' || state.tool === 'transform';
      // 面手柄一次判两套（移动的面移动器 + 缩放的面手柄，「变换」工具下两者都在）
      const emFace = (emMove || emScale) ? hitGizmoFaceAny(ev.clientX, ev.clientY) : null;
      // 顺序与物体模式一致：缩放手柄 → 移动箭头 → 旋转环
      if (emScale) {
        const sAxis = hitGizmoScaleAxis(ev.clientX, ev.clientY);
        if (sAxis) { if (onMesh ? enterMeshScale(ev.clientX, ev.clientY, sAxis) : enterPointScale(ev.clientX, ev.clientY, sAxis, null, { handle: true })) return; }
        else if (emFace && emFace.mode === 'scale') { if (onMesh ? enterMeshScale(ev.clientX, ev.clientY, null) : enterPointScale(ev.clientX, ev.clientY, null, emFace.face, { handle: true })) return; }
      }
      if (emMove) {
        const axis = hitGizmoAxis(ev.clientX, ev.clientY);
        const face = axis ? null : (emFace && emFace.mode === 'move' ? emFace.face : null);
        if (axis || face) { if (onMesh ? enterMeshGrab(ev.clientX, ev.clientY, axis) : enterPointGrab(ev.clientX, ev.clientY, axis)) return; }
      }
      if (emRotate) {
        const ring = ringHitInfo(ev.clientX, ev.clientY);
        const viewDist = viewRingDistance(ev.clientX, ev.clientY);
        if (viewDist < RING_HIT_PX && (!ring || viewDist <= ring.dist)) { if (onMesh ? enterMeshRotate(ev.clientX, ev.clientY, null) : enterPointRotate(ev.clientX, ev.clientY, null)) return; }
        else if (ring && ring.dist < RING_HIT_PX) { if (onMesh ? enterMeshRotate(ev.clientX, ev.clientY, ring.axis) : enterPointRotate(ev.clientX, ev.clientY, ring.axis)) return; }
      }
    }
    // 有可编辑网格时，左键点选**网格元素**（顶点/边/面）；没有才回落点云控制点。
    // 点在空白处不是「什么都不做」：那是**框选**的入口（Blender 里任何工具下拖空白都是框选），
    // 点一下（位移小于阈值）则在松手时清空选择——两件事共用同一次按下，判定推到 pointerup。
    if (meshEditTarget()) {
      const hit = pickMeshElement(ev.clientX, ev.clientY);
      if (hit) { selectElement(hit.id, ev.shiftKey); return; }
      boxSel = {
        x0: ev.clientX, y0: ev.clientY, x1: ev.clientX, y1: ev.clientY,
        shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey, mesh: true,
      };
      renderer.domElement.setPointerCapture(ev.pointerId); // 在画布外松手也要能结束框选
      const ov = document.getElementById('box-overlay');
      if (ov) ov.style.display = 'block';
      updateBoxOverlay();
      return;
    }
    handleEditModeClick(ev);
    return;
  }

  if (VIEW_TOOLS.includes(state.tool)) {
    const derived = selectionHasDerived() && !state.selectedFunction;
    // 有物体选中且没有更具体的旧模型选择时，本轮变换作用在**物体**上（§7.1 物体模式）
    const objTarget = objectTransformTarget();
    const isMove = state.tool === 'move' || state.tool === 'transform';
    const isRotate = state.tool === 'rotate' || state.tool === 'transform';
    const isScale = state.tool === 'scale' || state.tool === 'transform';
    let handled = false;
    // 面手柄一次判两套（移动的面移动器 + 缩放的面手柄），«变换» 工具下两者同时显示；
    // 射线求交按距离排序，靠内的缩放手柄先被命中——正是想要的优先级。
    const faceHit = (isMove || isScale) && !derived ? hitGizmoFaceAny(ev.clientX, ev.clientY) : null;

    // ① 缩放手柄（小方块）优先：体积小、位置明确，被箭头抢走会很难点中
    if (!handled && isScale) {
      const sAxis = derived ? null : hitGizmoScaleAxis(ev.clientX, ev.clientY);
      if (sAxis) {
        if (objTarget) handled = enterObjectScale(ev.clientX, ev.clientY, sAxis, null, { handle: true });
        else { enterScale(ev.clientX, ev.clientY, sAxis, null, { handle: true }); handled = true; }
      } else if (faceHit && faceHit.mode === 'scale') {
        if (objTarget) handled = enterObjectScale(ev.clientX, ev.clientY, null, faceHit.face, { handle: true });
        else { enterScale(ev.clientX, ev.clientY, null, faceHit.face, { handle: true }); handled = true; }
      }
    }
    // ② 移动控制器：轴箭头 / 面移动器
    if (!handled && isMove) {
      const axis = derived ? null : hitGizmoAxis(ev.clientX, ev.clientY);
      const face = (axis || derived) ? null : (faceHit && faceHit.mode === 'move' ? faceHit.face : null);
      if (axis || face) {
        if (objTarget) handled = enterObjectGrab(ev.clientX, ev.clientY, axis, face);
        else { enterGrab(ev.clientX, ev.clientY, axis, face); handled = true; }
      }
    }
    // ③ 旋转控制器：白圈（外圈）与轴环（内圈）就近判定，避免互相误命中
    if (!handled && isRotate) {
      const viewDist = derived ? Infinity : viewRingDistance(ev.clientX, ev.clientY);
      const ring = derived ? null : ringHitInfo(ev.clientX, ev.clientY);
      if (viewDist < RING_HIT_PX && (!ring || viewDist <= ring.dist)) {
        if (objTarget) handled = enterObjectRotate(ev.clientX, ev.clientY, null);
        else { enterViewRotate(ev.clientX, ev.clientY); handled = true; }
      } else if (ring && ring.dist < RING_HIT_PX) {
        if (objTarget) handled = enterObjectRotate(ev.clientX, ev.clientY, ring.axis);
        else { enterRotate(ev.clientX, ev.clientY, ring.axis); handled = true; }
      }
    }
    // 模态开始了就立刻亮 HUD（角度盘/读数），不等第一次 pointermove
    if (handled && modal) afterModalStart();
    // 点选粒子
    if (!handled) {
      const idx = pickParticleAt(ev.clientX, ev.clientY);
      if (idx >= 0) {
        const p = particleAt(idx);
        if (p) {
          const txtId = textOfParticleIndex().get(p.id);
          if (txtId) {
            // 文字粒子：选中整个文字对象并切到属性页
            selectTextObject(txtId);
            import('../ui/workspace.js').then((m) => m.ensurePanelOpen('props')).catch(() => {});
            rebuildPoints();
            syncSelectionClasses();
          } else {
            if (ev.shiftKey) { state.selected.has(p.id) ? state.selected.delete(p.id) : state.selected.add(p.id); }
            else if (!state.selected.has(p.id)) { state.selected.clear(); state.selected.add(p.id); }
            state.selectedFunction = null;
            state.selectedCamera = null; // 视口选中粒子即取消摄像机选中
            state.selectedText = null;
            state.selectedAudio = null;
            promoteGroupSelection();
            rebuildPoints();
            syncSelectionClasses();
          }
          handled = true;
        }
      }
    }
    // 空白：框选（五种工具共用——Blender 里任何工具下拖空白都是框选）
    if (!handled) {
      boxSel = { x0: ev.clientX, y0: ev.clientY, x1: ev.clientX, y1: ev.clientY, shift: ev.shiftKey };
      renderer.domElement.setPointerCapture(ev.pointerId); // 左键在画布外松开也要能结束框选
      document.getElementById('box-overlay').style.display = 'block';
      updateBoxOverlay();
    }
    return;
  }
});

renderer.domElement.addEventListener('pointermove', (ev) => {
  lastMouse.x = ev.clientX; lastMouse.y = ev.clientY;

  if (ev.pointerType === 'touch') {
    // OrbitControls 正在旋转/缩放的触控不参与编辑器悬停/预览逻辑。
    if (!gatedTouchIds.has(ev.pointerId)) return;
  }

  // 雕刻笔刷：一笔进行中时，指针每次移动都在**当前**点云上继续推。
  // 它不占用 `modal`——笔刷没有需要读数确认的数值，只报半径（见 §7.1 与 sculpt.js 注释）。
  if (sculptStroke) {
    updateSculptStroke(ev.clientX, ev.clientY);
    return;
  }

  if (modal) {
    if (modal.type === 'grab' || modal.type === 'fx-grab' || modal.type === 'camera-grab') updateGrab(ev.clientX, ev.clientY);    else if (modal.type === 'obj-grab') updateObjectGrab(ev.clientX, ev.clientY);
    else if (modal.type === 'scale' || modal.type === 'fx-scale') updateScale(ev.clientX, ev.clientY);
    else if (modal.type === 'obj-scale') updateObjectScale(ev.clientX, ev.clientY);
    else if (modal.type === 'pt-grab') updatePointGrab(ev.clientX, ev.clientY);
    else if (modal.type === 'pt-scale') updatePointScale(ev.clientX, ev.clientY);
    else if (modal.type === 'mesh-grab') updateMeshGrab(ev.clientX, ev.clientY);
    else if (modal.type === 'mesh-scale') updateMeshScale(ev.clientX, ev.clientY);
    else if (modal.type === 'mesh-rotate') updateMeshRotate(ev.clientX, ev.clientY);
    else if (modal.type === 'mesh-op') updateMeshOp(ev.clientX, ev.clientY);
    else if (modal.type === 'mesh-loopcut') updateMeshLoopCut(ev.clientX, ev.clientY);
    else if (modal.type === 'pt-rotate') updatePointRotate(ev.clientX, ev.clientY);
    else if (modal.type === 'rotate' || modal.type === 'group-rotate' || modal.type === 'fx-rotate' || modal.type === 'camera-rotate') updateRotate(ev.clientX, ev.clientY);
    else if (modal.type === 'obj-rotate') updateObjectRotate(ev.clientX, ev.clientY);
    else if (modal.type === 'primitive-create') updatePrimitiveCreate(ev.clientX, ev.clientY);
    else if (modal.type === 'view-rotate' || modal.type === 'group-view-rotate' || modal.type === 'fx-view-rotate' || modal.type === 'camera-view-rotate') updateViewRotate(ev.clientX, ev.clientY);
    return;
  }
  if (boxSel) { boxSel.x1 = ev.clientX; boxSel.y1 = ev.clientY; updateBoxOverlay(); return; }
  if (!drag) {
    // 悬停高亮：按当前工具点亮对应的把手。只有实际显示出来的那一件会被判，
    // 所以「变换」工具下三件共存也不会互相点亮。
    if (VIEW_TOOLS.includes(state.tool) && state.tool !== 'select' && (hasSelection() || !!getCamera(state.selectedCamera))) {
      const hoverMove = state.tool === 'move' || state.tool === 'transform';
      const hoverRotate = state.tool === 'rotate' || state.tool === 'transform';
      const hoverScale = state.tool === 'scale' || state.tool === 'transform';
      const faceHit = (hoverMove || hoverScale) ? hitGizmoFaceAny(ev.clientX, ev.clientY) : null;
      let ah = null, fh = null, rh = null, vh = false, sh = null, sf = null;
      if (hoverScale) {
        sh = hitGizmoScaleAxis(ev.clientX, ev.clientY);
        if (!sh && faceHit && faceHit.mode === 'scale') sf = faceHit.face;
      }
      if (!sh && !sf && hoverMove) {
        ah = hitGizmoAxis(ev.clientX, ev.clientY);
        if (!ah && faceHit && faceHit.mode === 'move') fh = faceHit.face;
      }
      if (!sh && !sf && !ah && !fh && hoverRotate) {
        // 白圈（外圈）与轴环（内圈）就近判定
        const viewDist = viewRingDistance(ev.clientX, ev.clientY);
        const ring = ringHitInfo(ev.clientX, ev.clientY);
        if (viewDist < RING_HIT_PX && (!ring || viewDist <= ring.dist)) { vh = true; }
        else if (ring && ring.dist < RING_HIT_PX) { rh = ring.axis; }
      }
      setGizmoHover(ah, rh, fh, vh, { axis: sh, face: sf });
    } else {
      setGizmoHover(null, null, null, false, null);
    }
    clearPreview();
    return;
  }
});

renderer.domElement.addEventListener('pointerup', (ev) => {
  if (ev.button !== 0) return;
  // 雕刻笔刷：松手 = 一笔结束（这一笔的撤销已经在 pointerdown 时压过栈了）
  if (sculptStroke) {
    endSculptStroke();
    return;
  }
  // 交互式新建第一相：松手 = 底面定稿，切到「拉高」相（**不结束**整个操作）
  if (modal && modal.type === 'primitive-create' && modal.phase === 'base') {
    advancePrimitiveCreate(ev.clientX, ev.clientY);
    return;
  }
  if (modal) { confirmModal(); return; }
  if (boxSel) {
    boxSel.x1 = ev.clientX; boxSel.y1 = ev.clientY;
    applyBoxSelection();
    boxSel = null;
    document.getElementById('box-overlay').style.display = 'none';
    rebuildPoints();
    return;
  }
  if (!drag) return;
  drag = null;
  controls.enabled = true;
  clearPreview();
  rebuildPoints();
});

// 视口右键（§13.2）：**不再平移视角**（平移改用 Shift+中键，与 Blender 一致）。
// 拖动中的右键仍是「打断当前操作」（Blender 的右键取消），此时不要再弹菜单——
// 用时间戳挡掉紧随其后的 contextmenu 事件。
let rightCancelAt = -1e9;
renderer.domElement.addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
  if (modal) { cancelModal(); return; }
  // 待建图元时右键 = 取消这个工具（Blender 的「右键取消当前工具」），不弹菜单
  if (cancelPrimitiveTool()) return;
  if (performance.now() - rightCancelAt < 350) return;
  // 「添加物体」等菜单挂在 UI 层：动态 import 打断 interaction ↔ object-actions 的循环
  const x = ev.clientX, y = ev.clientY;
  void import('../ui/object-actions.js')
    .then(m => m.showViewportContextMenu(x, y))
    .catch(() => {});
});

// 屏蔽浏览器右键菜单：空白处/按钮等不再弹出系统菜单；输入框与可编辑区保留复制/粘贴菜单。
window.addEventListener('contextmenu', (ev) => {
  const el = ev.target;
  const editable = el instanceof Element && (
    el.matches('input, textarea') ||
    !!el.closest('[contenteditable="true"]')
  );
  if (!editable) ev.preventDefault();
});
renderer.domElement.addEventListener('pointercancel', () => {
  if (boxSel) {
    boxSel = null;
    document.getElementById('box-overlay').style.display = 'none';
  }
  // 触屏拖动被系统打断：清理残留，避免 controls 一直禁用、下一次按下被强制收尾
  if (modal) confirmModal();
  if (drag) { drag = null; controls.enabled = true; clearPreview(); }
});
window.addEventListener('pointerup', () => { renderer.domElement.style.cursor = ''; });

window.addEventListener('keydown', (ev) => {
  const k = ev.key.toLowerCase();
  const el = ev.target;
  const isTextInput = el instanceof Element && (
    el.matches('input, textarea, select') ||
    !!el.closest('.cm-content, [contenteditable="true"]')
  );
  // 浏览器默认快捷键：Ctrl+R 刷新、Ctrl+P 打印，任何焦点下都屏蔽。
  if (ev.ctrlKey && (k === 'r' || k === 'p')) { ev.preventDefault(); return; }
  // 文本框内：文件级快捷键（保存/打开）依然生效，避免 Ctrl+S 触发浏览器保存对话框
  if (isTextInput) {
    if (ev.ctrlKey && k === 's') { ev.preventDefault(); void saveFile(); return; }
    if (ev.ctrlKey && k === 'o') { ev.preventDefault(); void openFile(); return; }
    return; // 其余保留默认文本操作（Ctrl+A/C/V/Z/Y 等）
  }
  // 非输入框内 Alt+Left 会触发浏览器后退，屏蔽；输入框内保留按词移动光标。
  if (ev.altKey && ev.key === 'ArrowLeft') { ev.preventDefault(); return; }
  // Tab：物体模式 ↔ 编辑模式（§7.1）。这是模式系统的唯一快捷键，
  // 且必须早于「锁摄像机屏蔽」——锁定摄像机只是视角被驱动，模式本身照样能切。
  if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    ev.preventDefault(); // 否则焦点会跳到下一个控件上
    requestToggleEditMode();
    return;
  }
  // 锁定摄像机时保留文件/播放/撤回等全局快捷键，屏蔽编辑类快捷键
  if (cameraViewLocked()) {
    if (ev.ctrlKey && (k === 'g' || k === 'a' || k === 'd' || k === 'c' || k === 'v')) { ev.preventDefault(); return; }
    if (k === 's' || k === 'delete' || k === 'escape') { ev.preventDefault(); return; }
  }
  if (ev.ctrlKey && k === 'z') { ev.preventDefault(); if (typeof texActive !== 'undefined' && texActive) { texUndo(); return; } if (ev.shiftKey) redo(); else undo(); return; }
  if (ev.ctrlKey && k === 'y') { ev.preventDefault(); if (typeof texActive !== 'undefined' && texActive) { texRedo(); return; } redo(); return; }
  if (ev.ctrlKey && k === 'n') { ev.preventDefault(); void newFile(); return; }
  if (ev.ctrlKey && k === 's') { ev.preventDefault(); void saveFile(); return; }
  if (ev.ctrlKey && k === 'o') { ev.preventDefault(); void openFile(); return; }
  if (ev.ctrlKey && k === 'g') { ev.preventDefault(); createGroup(); return; }
  if (ev.ctrlKey && k === 'a') { ev.preventDefault(); selectAll(); return; }
  if (ev.ctrlKey && k === 'd') { ev.preventDefault(); state.selected.clear(); state.selectedGroup = null; state.selectedFunction = null; state.selectedCamera = null; rebuildPoints(); syncSelectionClasses(); return; }
  if (ev.ctrlKey && k === 'c') { ev.preventDefault(); copySelected(); return; }
  if (ev.ctrlKey && k === 'v') { ev.preventDefault(); pasteClipboard(); return; }
  if (k === ' ') { ev.preventDefault(); togglePlay(); return; }
  // 待建图元（创建工具）：Esc 取消它（与右键、点工具条按钮同一件事）
  if (k === 'escape' && !modal && cancelPrimitiveTool()) { ev.preventDefault(); return; }
  if (modal) {
    if (k === 'escape') cancelModal();
    else if (k === 'enter') { if (modal.type === 'mesh-knife') applyMeshKnifeModal(); confirmModal(); }
    else if (k === 'backspace' && modal.type === 'mesh-knife') undoKnifePoint();
    else if (k === 'backspace') handleModalNumericKey(ev);
    else if (/^[0-9]$/.test(ev.key) || ev.key === '-' || ev.key === '.' || ev.key === ',') handleModalNumericKey(ev);
    else if (k === 'x' || k === 'y' || k === 'z') {
      // 轴向约束：Blender 里再按一次同一个轴就解除（自由变换）
      const axisKey = k.toUpperCase();
      const kind = hudKindOf(modal.type);
      if (kind === 'rotate' && !modal.view) {
        setRotateAxisKey(modal, axisKey);
        // 输入态下轴向决定位移方向，换轴要同步方向，否则「沿 Y 移动 3」会沿旧轴走
        if (modal.__typed != null) modal.__dir = AXIS_VECTORS[axisKey];
        pushModalHud('rotate', 0, modal); // 轴向标签与表盘立刻跟上
      } else if (kind === 'scale') {
        modal.axisKey = modal.axisKey === axisKey ? null : axisKey;
        // `axes` 是真正决定「缩哪几个轴」的字段（面手柄有两个轴）；键盘换轴时同步过去，
        // 否则从面手柄拖到一半再按 X，缩放行为还停在面手柄的两轴上。
        modal.axes = modal.axisKey ? [modal.axisKey] : [];
        modal.face = null;
        modal.probe = null;
        pushModalHud('scale', 1, modal);
      } else if (kind === 'move') {
        modal.axis = modal.axis === axisKey ? null : axisKey;
        if (modal.axis) modal.face = null; // 切换为单轴约束时放弃面移动
        modal.axisKey = modal.axis;
        if (modal.__typed != null) modal.__dir = modal.axis ? AXIS_VECTORS[modal.axis] : modal.__dir;
        setDragAxisHighlight();
        pushModalHud('move', 0, modal);
      }
    }
    return;
  }
  // 编辑类模式下的快捷键（§7.1）：
  //   `G`/`R`/`S` 改**控制点**（物体级快捷键在这里被屏蔽——同一个 S 不该把整个物体缩了）；
  //   `A` 全选控制点、`Alt+A` 全不选；`Esc` 清空点选择。
  // 文件/播放/撤销类快捷键在本行之前已处理，编辑模式下照旧可用。
  if (isEditableMode()) {
    // 有可编辑网格时：`1`/`2`/`3` 切元素模式，点选 / 全选 / G·R·S 都作用在**网格元素**上；
    // 没有（点云 / 摄像机 / 还没烘盘）才回落点云控制点那套。两者是两套下标，不能混。
    if (meshEditTarget()) {
      if (k === '1' || k === '2' || k === '3') {
        ev.preventDefault();
        setElementMode(['vertex', 'edge', 'face'][Number(k) - 1]);
        return;
      }
      if (k === 'escape') { clearElementSelection(); return; }
      if (k === 'a' && ev.altKey) { ev.preventDefault(); clearElementSelection(); return; }
      if (k === 'a' && !ev.ctrlKey) { ev.preventDefault(); selectElements(allMeshElementIds()); return; }
      if (k === 'g') { if (enterMeshGrab(lastMouse.x, lastMouse.y, null)) afterModalStart(); return; }
      if (k === 'r') { if (enterMeshRotate(lastMouse.x, lastMouse.y, null)) afterModalStart(); return; }
      if (k === 's') { if (enterMeshScale(lastMouse.x, lastMouse.y, null)) afterModalStart(); return; }
      return;
    }
    if (k === 'escape') { clearPointSelection(); return; }
    if (k === 'a' && ev.altKey) { ev.preventDefault(); clearPointSelection(); return; }
    if (k === 'a' && !ev.ctrlKey) {
      const n = editSelectAll();
      if (n > 0) ev.preventDefault();
      return;
    }
    if (k === 'g') { enterPointGrab(lastMouse.x, lastMouse.y, null); return; }
    if (k === 'r') { enterPointRotate(lastMouse.x, lastMouse.y, null); return; }
    if (k === 's') { enterPointScale(lastMouse.x, lastMouse.y, null, null); return; }
    return;
  }
  // 「添加」菜单（Blender 的 Shift+A）。工具列表里不再有摄像机/文字两种工具，
  // 所有「能新增的东西」都收在这个菜单里（§13.1.3）。
  if (k === 'a' && ev.shiftKey && !ev.ctrlKey && !ev.altKey) {
    ev.preventDefault();
    void import('../ui/object-actions.js')
      .then(m => m.showAddMenu(lastMouse.x, lastMouse.y))
      .catch(() => {});
    return;
  }
  // Blender 式算子入口（§13.2 键位表）：G 移动 / R 旋转 / S 缩放。
  // 公转-自转切换让位给 `Shift+R`（旧语义是单独的 R，与「R = 旋转算子」冲突）。
  if (k === 'r' && ev.shiftKey && state.tool === 'rotate') {
    state.rotMode = 'orbit'; // 按住 Shift+R 期间为公转
    updateGizmo();
    return;
  }
  if (k === 'g') {
    if (objectTransformTarget()) enterObjectGrab(lastMouse.x, lastMouse.y, null, null);
    else enterGrab(lastMouse.x, lastMouse.y, null, null);
    afterModalStart();
    return;
  }
  if (k === 'r') {
    if (objectTransformTarget()) enterObjectRotate(lastMouse.x, lastMouse.y, null);
    else enterViewRotate(lastMouse.x, lastMouse.y);
    afterModalStart();
    return;
  }
  if (k === 's') {
    if (objectTransformTarget()) enterObjectScale(lastMouse.x, lastMouse.y, null, null);
    else enterScale(lastMouse.x, lastMouse.y, null, null);
    afterModalStart();
    return;
  }
  if (k === 'delete') deleteSelected();
  else if (k === 'escape') { state.selected.clear(); state.selectedGroup = null; state.selectedFunction = null; state.selectedCamera = null; rebuildPoints(); syncSelectionClasses(); }
});

window.addEventListener('keyup', (ev) => {
  if (ev.key.toLowerCase() === 'r') {
    state.rotMode = 'spin'; // 松开 R（或 Shift+R）恢复自转
    if (state.tool === 'rotate') updateGizmo();
  }
});

export function updateBoxOverlay() {
  const ov = document.getElementById('box-overlay');
  const rect = renderer.domElement.getBoundingClientRect();
  const x = Math.min(boxSel.x0, boxSel.x1) - rect.left;
  const y = Math.min(boxSel.y0, boxSel.y1) - rect.top;
  ov.style.left = x + 'px'; ov.style.top = y + 'px';
  ov.style.width = Math.abs(boxSel.x1 - boxSel.x0) + 'px';
  ov.style.height = Math.abs(boxSel.y1 - boxSel.y0) + 'px';
}

// 选中集合恰好等于某组全部成员时，自动提升为选中该组
export function promoteGroupSelection() {
  for (const [gname, members] of Object.entries(state.groups)) {
    if (members.length === 0) continue;
    if (state.selected.size === members.length && members.every(id => state.selected.has(id))) {
      state.selectedGroup = gname;
      state.selectedFunction = null;
      return;
    }
  }
  state.selectedGroup = null;
}

// 按优先级解析选中：函数对象 > 组 > 单个粒子
export function resolveSelectionPriority() {
  state.selectedFunction = null;
  state.selectedGroup = null;
  // 先看函数对象：选中集合覆盖某函数对象的全部派生粒子 → 选中该函数对象
  for (const fx of state.functions) {
    const ids = state.particles.filter(p => p.fx === fx.id).map(p => p.id);
    if (ids.length > 0 && ids.every(id => state.selected.has(id))) {
      state.selectedFunction = fx.id;
      return;
    }
  }
  // 再看组：选中集合恰好等于某组全部成员 → 提升为选中该组
  promoteGroupSelection();
}

export function applyBoxSelection() {
  const rect = renderer.domElement.getBoundingClientRect();
  // 编辑模式 + 有可编辑网格：框选落到**网格元素**（顶点/边/面），与点云框选是两套下标。
  // 口径见 core/mesh-edit-select.js 与 docs §7.1.3.4：顶点=投影在框内、边=两端都在、
  // 面=所有顶点都在；不做遮挡判断（框选是穿透的）。
  const meshObj = meshEditTarget();
  if (boxSel && boxSel.mesh && meshObj) {
    const m = editableMeshOfObject(meshObj);
    const world = meshEditWorldPositions(meshObj);
    const box = normalizeRect(boxSel.x0 - rect.left, boxSel.y0 - rect.top, boxSel.x1 - rect.left, boxSel.y1 - rect.top);
    if (!m || !world) return;
    // 点一下空白（<3px）= 清空选择；拖动才是框选。Shift 加选 / Ctrl 减选与 Blender 一致。
    if (isClickBox(box) && !boxSel.shift && !boxSel.ctrl) { clearElementSelection(); return; }
    const n = m.positions.length / 3;
    const xy = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const p = projectToScreen(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]);
      xy[i * 2] = p.x; xy[i * 2 + 1] = p.y;
    }
    const ids = elementsInRect(m, xy, box, getElementMode());
    if (boxSel.ctrl) deselectElements(ids);
    else selectElements(ids, !!boxSel.shift);
    return;
  }
  const x0 = Math.min(boxSel.x0, boxSel.x1) - rect.left, y0 = Math.min(boxSel.y0, boxSel.y1) - rect.top;
  const x1 = Math.max(boxSel.x0, boxSel.x1) - rect.left, y1 = Math.max(boxSel.y0, boxSel.y1) - rect.top;

  // v18 物体模型：框选也要能选中**物体**。早先这里只遍历 state.particles 与文字粒子，
  // 用物体搭出来的场景里拖框「什么都选不中」（用户报的「框选工具无法选中」）。
  // 判据：物体世界点云里落在框内的采样点最多者被选中；点云抽样，几万个点也不卡。
  if (!isEditableMode()) {
    let bestId = null, bestHits = 0;
    for (const obj of listObjects()) {
      if (!obj || obj.visible === false || obj.locked) continue;
      const pts = objectWorldPoints(obj, { timeMs: state.time });
      if (!pts || !pts.count) continue;
      const step = Math.max(1, Math.floor(pts.count / 400));
      let hits = 0;
      for (let i = 0; i < pts.count; i += step) {
        const s = projectToScreen(pts.positions[i * 3], pts.positions[i * 3 + 1], pts.positions[i * 3 + 2]);
        if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) hits++;
      }
      if (hits > bestHits) { bestHits = hits; bestId = obj.id; }
    }
    if (bestId) {
      state.selectedObject = bestId;
      state.selected.clear();
      state.selectedGroup = null; state.selectedFunction = null;
      state.selectedCamera = null; state.selectedText = null; state.selectedAudio = null;
      rebuildPoints();
      syncSelectionClasses();
      return;
    }
  }
  const sel = new Set();
  const derivedFx = new Set();
  const textHits = new Map(); // 文字对象 id → 框内成员数
  const textIdx = textOfParticleIndex();
  for (const p of state.particles) {
    const v = currentVisual(p).pos;
    const s = projectToScreen(v[0], v[1], v[2]);
    if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) {
      const txtId = textIdx.get(p.id);
      if (txtId) textHits.set(txtId, (textHits.get(txtId) || 0) + 1);
      else {
        sel.add(p.id);
        if (p.fx) derivedFx.add(p.fx);
      }
    }
  }
  if (textHits.size > 0) {
    // 框选碰到文字粒子 → 选中命中最多的文字对象
    let bestId = null, bestN = -1;
    for (const [id, n] of textHits) if (n > bestN) { bestN = n; bestId = id; }
    state.selected.clear();
    state.selectedText = bestId;
    state.selectedGroup = null;
    state.selectedFunction = null;
    state.selectedAudio = null;
  } else if (derivedFx.size > 0) {
    // 框选命中派生粒子时，直接选中其函数对象（整组派生粒子），不再单独选中部分派生粒子
    const ids = new Set(state.particles.filter(p => derivedFx.has(p.fx)).map(p => p.id));
    if (boxSel.shift) for (const id of ids) state.selected.add(id);
    else state.selected = ids;
    state.selectedFunction = derivedFx.values().next().value;
    state.selectedGroup = null;
    state.selectedText = null;
  } else {
    if (boxSel.shift) for (const id of sel) state.selected.add(id);
    else state.selected = sel;
    state.selectedText = null;
    resolveSelectionPriority();
  }
  state.selectedCamera = null; // 框选其他对象即取消摄像机选中
  syncSelectionClasses();
  if (state.selectedFunction) refreshFunctionPanel(); // 选中函数对象时刷新其属性面板
}
