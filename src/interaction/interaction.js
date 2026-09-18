// 交互：Blender 式操作。视口点选/框选、移动/旋转/缩放拖拽、绘制工具、剪贴板、
// 快捷键与绘制数量编辑。

import * as THREE from 'three';
import { state, getParticle, getFunction, getCamera, isDerivedParticle, RAD2DEG, DEG2RAD, nextGroupName, DEFAULT_CAMERA_ID } from '../core/constants.js';
import { shiftHeld } from './input-state.js';
import { camera, renderer, controls, raycaster, pointer, gizmoGroup, gizmoRotateGroup, gizmoRingSegs, gizmoRingSegDirs, gizmoViewRing, gizmoFaces, gizmoArrows, gizmoScaleHandles, gizmoScalePlanes, GIZMO_SCALE_PLANE_DEFS, AXIS_RING_COLORS, GIZMO_FACE_DEFS, RING_NORMALS, RING_SEGMENTS, RING_SEG_ARC, resetWorldAxisState, focalLengthPx, setMatColor, effectPickData, colorPointPickEntries, setColorPointSelectedKeys } from '../scene/scene.js';
import { currentVisual, componentValueAt, rebuildPoints, clearPreview, rotVectorAt, spinVectorAt, orbitCenterAt, trackValueAt, findTrackByPr, groupScaleAt, spinMatrix, mat3VecArray, applyLocalSpinRotation, applyLocalSpinRotationVec, applyLocalOrbitRotation, applyLocalOrbitRotationVec, eulerNearPrevDeg, ownerSpinSpace, ownerRotSpace } from '../core/animation.js';
import { screenToNdc, viewToWorld, pickParticleAt, particleAt, projectToScreen, distToSegment, selectionCentroid, updateGizmo, updateGizmoFrame, pickPointInCloud } from './gizmo.js';
import { ARROW_HIT_LEN, AXIS_HIT_PX, RING_HIT_PX, RING_RADIUS, VIEW_RING_RADIUS, SCALE_PLANE_AXES } from '../core/gizmo-layout.js';
import { ownerCurrentCentroid, deleteGroup, createGroup } from '../ui/tree.js';
import { refreshFunctionPanel } from '../ui/panels.js';
import { refreshTimelineTree, syncSelectionClasses } from '../ui/timeline-tree.js';
import { editRotationVector, editScaleVector, editOwnerPosMove, editValueAtPlayheadInner, editParticles, addParticle, removeGroupAndTracks } from '../core/edit.js';
import { pushUndo, restore, popUndo, undo, redo } from '../state/undo.js';
import { deleteFunctionObject } from '../core/generators.js';
import { texUndo, texRedo, texActive } from '../ui/texture-editor.js';
import { togglePlay, refreshCameraTabs, refreshEffectPreview } from '../main.js';
import { saveFile, openFile, newFile } from '../io/io.js';
import { nextCameraId, nextCameraName } from '../core/constants.js';
import { paletteNum } from '../core/palette.js';
import { createCameraAt, camOrientationQuaternion, cameraPoseAt } from '../core/cameras.js';
import { buildTextObject } from '../core/text-objects.js';
import { snapHeld } from './input-state.js';
import { effTrackWrite, effTrackValueAt } from '../core/effects/effect-kf.js';
import { selectEffect } from '../core/effects/effect-actions.js';
import { hudSpec, snapScale } from '../core/modal-hud.js';
import { showModalHud, updateModalHud, hideModalHud } from '../ui/modal-hud.js';
import { showAngleDial, updateAngleDial, hideAngleDial } from '../scene/angle-dial.js';

export let drag = null;
export let modal = null;
export let boxSel = null;
export const lastMouse = { x: 0, y: 0 };

// 框选选中的上色点 key 集（'effectId:layerIndex:cpIndex'）；拖动其中任一点 = 整组一起移
export const selectedColorPoints = new Set();
function syncColorPointSelection() { setColorPointSelectedKeys(selectedColorPoints); }

// 视口工具：与 ui/tool-list.js 的注册表一一对应。放在这里是因为交互分派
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
    const T = Math.round(state.time);
    const pose = cameraPoseAt(cam.id, T);
    if (!pose) return;
    pushUndo();   // 取不到相机姿态就返回：别留一个「什么都没改」的撤销项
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
  // 效果线：选中效果时移动 = 拖效果中心；面板选中了层 = 拖该层位移（都走 kf 意识写入）
  const efx = activeEffectFx();
  if (efx) {
    pushUndo();
    const li = Number.isInteger(state.selectedLayerIndex) && state.selectedLayerIndex >= 0 ? state.selectedLayerIndex : -1;
    const layer = li >= 0 ? (efx.layers || [])[li] : null;
    const c = effectToolPoint(efx);
    modal = {
      type: 'eff-grab',
      effectId: efx.id,
      layerIndex: layer && layer.kind === 'emitter' ? li : -1,
      targets: layer && layer.kind === 'emitter' ? ['offset.x', 'offset.y', 'offset.z'] : ['center.x', 'center.y', 'center.z'],
      startBase: (layer && layer.kind === 'emitter' && Array.isArray(layer.offset) ? layer.offset : (Array.isArray(efx.center) ? efx.center : [0, 0, 0])).slice(),
      centroid: c, axis: axis || null, axisKey: axis, face: face || null,
    };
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
  // 效果线：缩放 = 改作用层的 emit.scale（kf 意识：有轨道时在播放头打帧）
  const efx = activeEffectFx();
  const elayer = effectToolLayer(efx);
  if (efx && elayer) {
    pushUndo();
    const T = Math.round(state.time);
    modal = {
      type: 'eff-scale',
      effectId: efx.id,
      layerIndex: (efx.layers || []).indexOf(elayer),
      startScale: Number(effTrackValueAt(elayer, 'emit.scale', T)) || 1,
      startClient: { x: clientX, y: clientY }, ...common,
    };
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

// —— 模态操作 HUD ——
// 拖动期间每次 update* 都推一次读数，绘制交给 ui/modal-hud.js。
// 分工的理由：模态算子里已经有「camera/fx/group/粒子」四种分支，再混进绘制逻辑，
// 出问题时分不清是「拽错了」还是「画错了」。

/** 模态类型 → HUD 类型。四类模态的命名都以 move/scale/rotate 收尾，按名判即可 */
export function hudKindOf(type) {
  if (!type) return null;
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
  const m = modal;
  if (!m) return;
  const kind = hudKindOf(m.type);
  if (m.__typed == null || !Number.isFinite(Number(m.__typed))) {
    // 输入态被清掉（只输了一个负号/空串）：只刷新 HUD，不动数据
    pushModalHud(kind, 0, m);
    return;
  }
  if (kind === 'move') {
    updateGrab(lastMouse.x, lastMouse.y);
  } else if (kind === 'scale') {
    updateScale(lastMouse.x);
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

// —— 效果线交互目标 ——
// 选中的效果；没显式选中退回列表第一条（与 activeEffect 同规则，但不依赖 effect-actions 的 state 判断）
function activeEffectFx() {
  const list = state.effects || [];
  if (state.selectedEffectId) {
    const hit = list.find(e => e && e.id === state.selectedEffectId);
    if (hit) return hit;
  }
  return list[0] || null;
}

// 工具作用层：面板选中的发射器层，否则第一条开着的发射器层（旋转/缩放必须有一个层）
function effectToolLayer(fx) {
  const li = Number.isInteger(state.selectedLayerIndex) && state.selectedLayerIndex >= 0 ? state.selectedLayerIndex : -1;
  const layers = fx && Array.isArray(fx.layers) ? fx.layers : [];
  if (li >= 0) {
    const l = layers[li];
    if (l && l.kind === 'emitter') return l;
  }
  return layers.find(l => l && l.kind === 'emitter' && l.enabled !== false) || layers.find(l => l && l.kind === 'emitter') || null;
}

// gizmo 落点（世界坐标）：选中层时 = 中心 + 层位移；否则效果中心
function effectToolPoint(fx) {
  const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
  const li = Number.isInteger(state.selectedLayerIndex) && state.selectedLayerIndex >= 0 ? state.selectedLayerIndex : -1;
  const layer = li >= 0 ? (fx.layers || [])[li] : null;
  const off = layer && layer.kind === 'emitter' && Array.isArray(layer.offset) ? layer.offset : [0, 0, 0];
  return [center[0] + off[0], center[1] + off[1], center[2] + off[2]];
}

// 效果改动后的轻量刷新（拖动期间只刷预览，结构刷新放到拖完）
function refreshEffectsUI(light) {
  refreshEffectPreview();
  if (light) return;
  refreshTimelineTree(true);
  import('../ui/effect-panel.js').then(m => { if (m.refreshEffectPanel) m.refreshEffectPanel(); }).catch(() => {});
}

// 上色点屏幕近邻点选（12px 容差）：球标记没有拾取网格，按投影距离选最近
function pickColorPointAt(clientX, clientY) {
  const entries = colorPointPickEntries();
  if (!entries.length) return -1;
  const positions = new Float32Array(entries.length * 3);
  for (let i = 0; i < entries.length; i++) {
    positions[i * 3] = entries[i].world[0];
    positions[i * 3 + 1] = entries[i].world[1];
    positions[i * 3 + 2] = entries[i].world[2];
  }
  return pickPointInCloud(positions, entries.length, clientX, clientY, 12);
}

// 效果预览粒子屏幕近邻点选：命中即选中该效果
function pickEffectAt(clientX, clientY) {
  const d = effectPickData();
  if (!d || !d.ids || d.ids.length === 0) return -1;
  return pickPointInCloud(d.positions, d.ids.length, clientX, clientY, 10);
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
    const T = Math.round(state.time);
    const pose = cameraPoseAt(cam.id, T);
    if (!pose) return;
    pushUndo();   // 取不到相机姿态就返回：别留一个「什么都没改」的撤销项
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
  // 效果线：旋转 = 改作用层的 rot（度，kf 意识）。绕 gizmo 点（层位移点）公转式旋转。
  const efx = activeEffectFx();
  const elayer = effectToolLayer(efx);
  if (efx && elayer) {
    pushUndo();
    const T = Math.round(state.time);
    const c = effectToolPoint(efx);
    const startRot = [
      Number(effTrackValueAt(elayer, 'rot.x', T)) || 0,
      Number(effTrackValueAt(elayer, 'rot.y', T)) || 0,
      Number(effTrackValueAt(elayer, 'rot.z', T)) || 0,
    ];
    const { axArr, u, v } = rotationBasis(axis);
    const p0 = rayOnAxisPlane(clientX, clientY, axArr, c);
    const startAngle = p0 ? angleInBasis(p0, c, u, v) : 0;
    modal = {
      type: 'eff-rotate', effectId: efx.id, layerIndex: (efx.layers || []).indexOf(elayer),
      centroid: c, axis: axArr, axisKey: axis, axisIndex: AXIS_INDEX[axis] ?? 1,
      startRot, u, v, startAngle,
    };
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
  modal = null;
  controls.enabled = true;
  resetWorldAxisState();
  hideModalHud();
  hideAngleDial();
  const snap = popUndo();
  if (snap) restore(snap);
  updateGizmoFrame(); // 恢复圆环/视图环显示
  setGizmoHover(null, null, null, false); // 恢复拖拽高亮为基色
}

export function confirmModal() {
  const wasEffectModal = modal && (modal.type === 'eff-grab' || modal.type === 'eff-scale' || modal.type === 'eff-rotate' || modal.type === 'cp-grab');
  modal = null;
  controls.enabled = true;
  resetWorldAxisState();
  hideModalHud();
  hideAngleDial();
  updateGizmoFrame();
  setGizmoHover(null, null, null, false); // 恢复拖拽高亮为基色
  // 效果线拖动结束：结构/行标签可能变了（轨道帧数、值），做一次完整刷新
  if (wasEffectModal) refreshEffectsUI(false);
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
  if (!m || (m.type !== 'grab' && m.type !== 'fx-grab' && m.type !== 'camera-grab' && m.type !== 'eff-grab' && m.type !== 'cp-grab')) return;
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
  if (m.type === 'eff-grab') {
    // 效果中心 / 层位移：kf 意识写入（有轨道时在播放头打帧）
    const fx = state.effects.find(e => e.id === m.effectId);
    const owner = m.layerIndex >= 0 && fx ? (fx.layers || [])[m.layerIndex] : fx;
    if (!owner) return;
    const T = Math.round(state.time);
    for (let i = 0; i < 3; i++) {
      effTrackWrite(owner, m.targets[i], m.startBase[i] + d[i], T);
    }
    refreshEffectsUI(true);
    return;
  }
  if (m.type === 'cp-grab') {
    // 上色点拖拽：世界位移 − 各点所属效果中心 = 层局部坐标；框选多选时整组一起移
    for (const c of m.cps || []) {
      const fx = state.effects.find(x => x && x.id === c.effectId);
      const layer = fx && (fx.layers || [])[c.layerIndex];
      const cp = layer && Array.isArray(layer.colorPoints) && layer.colorPoints[c.cpIndex];
      if (!cp) continue;
      const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
      cp.pos[0] = c.startPos[0] + d[0] - center[0];
      cp.pos[1] = c.startPos[1] + d[1] - center[1];
      cp.pos[2] = c.startPos[2] + d[2] - center[2];
    }
    refreshEffectsUI(true);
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
  if (!m || (m.type !== 'scale' && m.type !== 'fx-scale' && m.type !== 'eff-scale')) return;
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
  if (m.type === 'eff-scale') {
    // 层大小倍率：只改 x（效果层是等比缩放，emit.scale 一个值）
    const fx = state.effects.find(e => e.id === m.effectId);
    const layer = fx && (fx.layers || [])[m.layerIndex];
    if (!layer) return;
    const T = Math.round(state.time);
    const s = Math.max(0.02, m.startScale * k[0]);
    effTrackWrite(layer, 'emit.scale', s, T);
    refreshEffectsUI(true);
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
  if (!m || (m.type !== 'rotate' && m.type !== 'group-rotate' && m.type !== 'fx-rotate' && m.type !== 'camera-rotate' && m.type !== 'eff-rotate')) return;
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
  if (m.type === 'eff-rotate') {
    // 层整体旋转：绕世界轴累加角度（rot 语义 = 绕层中心的 X→Y→Z 外旋）
    const fx = state.effects.find(e => e.id === m.effectId);
    const layer = fx && (fx.layers || [])[m.layerIndex];
    if (!layer) return;
    const T = Math.round(state.time);
    const newRot = m.startRot.slice();
    newRot[m.axisIndex] += angle * RAD2DEG;
    for (const [i, ax] of ['x', 'y', 'z'].entries()) {
      effTrackWrite(layer, 'rot.' + ax, newRot[i], T);
    }
    refreshEffectsUI(true);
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
    if (modal) { ev.stopImmediatePropagation(); cancelModal(); }
    renderer.domElement.style.cursor = 'grabbing';
    return;
  }
  if (ev.button === 1) { renderer.domElement.style.cursor = 'grabbing'; return; }
  if (ev.button !== 0) return;


  if (VIEW_TOOLS.includes(state.tool)) {
    const derived = selectionHasDerived() && !state.selectedFunction;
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
        enterScale(ev.clientX, ev.clientY, sAxis, null, { handle: true }); handled = true;
      } else if (faceHit && faceHit.mode === 'scale') {
        enterScale(ev.clientX, ev.clientY, null, faceHit.face, { handle: true }); handled = true;
      }
    }
    // ② 移动控制器：轴箭头 / 面移动器
    if (!handled && isMove) {
      const axis = derived ? null : hitGizmoAxis(ev.clientX, ev.clientY);
      const face = (axis || derived) ? null : (faceHit && faceHit.mode === 'move' ? faceHit.face : null);
      if (axis || face) {
        enterGrab(ev.clientX, ev.clientY, axis, face); handled = true;
      }
    }
    // ③ 旋转控制器：白圈（外圈）与轴环（内圈）就近判定，避免互相误命中
    if (!handled && isRotate) {
      const viewDist = derived ? Infinity : viewRingDistance(ev.clientX, ev.clientY);
      const ring = derived ? null : ringHitInfo(ev.clientX, ev.clientY);
      if (viewDist < RING_HIT_PX && (!ring || viewDist <= ring.dist)) {
        enterViewRotate(ev.clientX, ev.clientY); handled = true;
      } else if (ring && ring.dist < RING_HIT_PX) {
        enterRotate(ev.clientX, ev.clientY, ring.axis); handled = true;
      }
    }
    // 模态开始了就立刻亮 HUD（角度盘/读数），不等第一次 pointermove
    if (handled && modal) afterModalStart();
    // 上色点拖拽（移动/变换工具）：优先于点选粒子——点在粒子上空时要拖得动它。
    // 框选选中了多个点时，拖其中任一点 = 整组一起移。
    if (!handled && isMove) {
      const ci = pickColorPointAt(ev.clientX, ev.clientY);
      if (ci >= 0) {
        const e = colorPointPickEntries()[ci];
        const key = e ? e.effectId + ':' + e.layerIndex + ':' + e.cpIndex : '';
        const multi = selectedColorPoints.has(key) && selectedColorPoints.size > 1;
        const keys = multi ? [...selectedColorPoints] : [key];
        const cps = [];
        for (const k of keys) {
          const [fxId, li, ci2] = k.split(':');
          const f = state.effects.find(x => x && x.id === fxId);
          const l = f && (f.layers || [])[Number(li)];
          const cp = l && Array.isArray(l.colorPoints) && l.colorPoints[Number(ci2)];
          if (cp) cps.push({ effectId: fxId, layerIndex: Number(li), cpIndex: Number(ci2), startPos: cp.pos.slice() });
        }
        if (cps.length > 0) {
          pushUndo();
          modal = {
            type: 'cp-grab', cps, centroid: e ? e.world.slice() : [0, 0, 0],
            axis: null, axisKey: null, face: null,
          };
          controls.enabled = false;
          handled = true;
        }
      }
    }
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
    // 点效果预览粒子 → 选中该效果（五种工具通用；效果预览是唯一入口之外的第二条选中路径）
    if (!handled) {
      const ei = pickEffectAt(ev.clientX, ev.clientY);
      if (ei >= 0) {
        const d = effectPickData();
        const id = d.ids[ei];
        if (id) {
          selectEffect(state, id);
          state.selectedLayerIndex = -1;
          selectedColorPoints.clear();
          syncColorPointSelection();
          refreshEffectsUI(true);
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
  }
});

renderer.domElement.addEventListener('pointermove', (ev) => {
  lastMouse.x = ev.clientX; lastMouse.y = ev.clientY;

  if (ev.pointerType === 'touch') {
    // OrbitControls 正在旋转/缩放的触控不参与编辑器悬停/预览逻辑。
    if (!gatedTouchIds.has(ev.pointerId)) return;
  }

  if (modal) {
    if (modal.type === 'grab' || modal.type === 'fx-grab' || modal.type === 'camera-grab' || modal.type === 'eff-grab' || modal.type === 'cp-grab') updateGrab(ev.clientX, ev.clientY);
    else if (modal.type === 'scale' || modal.type === 'fx-scale' || modal.type === 'eff-scale') updateScale(ev.clientX, ev.clientY);
    else if (modal.type === 'view-rotate' || modal.type === 'group-view-rotate' || modal.type === 'fx-view-rotate' || modal.type === 'camera-view-rotate') updateViewRotate(ev.clientX, ev.clientY);
    else if (modal.type === 'rotate' || modal.type === 'group-rotate' || modal.type === 'fx-rotate' || modal.type === 'camera-rotate' || modal.type === 'eff-rotate') updateRotate(ev.clientX, ev.clientY);
    return;
  }
  if (boxSel) { boxSel.x1 = ev.clientX; boxSel.y1 = ev.clientY; updateBoxOverlay(); return; }
  if (!drag) {
    // 悬停高亮：按当前工具点亮对应的把手。只有实际显示出来的那一件会被判，
    // 所以「变换」工具下三件共存也不会互相点亮。
    if (VIEW_TOOLS.includes(state.tool) && state.tool !== 'select' && (hasSelection() || !!getCamera(state.selectedCamera) || !!activeEffectFx())) {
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
  }
});

renderer.domElement.addEventListener('pointerup', (ev) => {
  if (ev.button !== 0) return;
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
  // 文本框 = 输入/文本域/下拉/代码编辑器；滑块(range)/勾选框不算——
  // 滑块拖动后焦点还在上面，把它当文本框会让 Ctrl+Z 被浏览器吞掉（用户实测「拖完撤销不了」）。
  const isTextInput = el instanceof Element && (
    (el.matches('textarea, select')) ||
    (el.matches('input') && el.type !== 'range' && el.type !== 'checkbox') ||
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
  if (modal) {
    if (k === 'escape') cancelModal();
    else if (k === 'enter') confirmModal();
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
  // Blender 式算子入口：G 移动 / R 旋转 / S 缩放。
  // 公转-自转切换让位给 `Shift+R`（旧语义是单独的 R，与「R = 旋转算子」冲突）。
  if (k === 'r' && ev.shiftKey && state.tool === 'rotate') {
    state.rotMode = 'orbit'; // 按住 Shift+R 期间为公转
    updateGizmo();
    return;
  }
  if (k === 'g') {
    enterGrab(lastMouse.x, lastMouse.y, null, null);
    afterModalStart();
    return;
  }
  if (k === 'r') {
    enterViewRotate(lastMouse.x, lastMouse.y);
    afterModalStart();
    return;
  }
  if (k === 's') {
    enterScale(lastMouse.x, lastMouse.y, null, null);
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
  const x0 = Math.min(boxSel.x0, boxSel.x1) - rect.left, y0 = Math.min(boxSel.y0, boxSel.y1) - rect.top;
  const x1 = Math.max(boxSel.x0, boxSel.x1) - rect.left, y1 = Math.max(boxSel.y0, boxSel.y1) - rect.top;

  // 框选范围里的上色点：优先于效果/粒子（点比粒子小，框到点了就该选点），选中后整组可拖
  const cpEntries = colorPointPickEntries();
  if (cpEntries.length > 0) {
    const cpKeys = new Set();
    for (let i = 0; i < cpEntries.length; i++) {
      const e = cpEntries[i];
      const s = projectToScreen(e.world[0], e.world[1], e.world[2]);
      if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) {
        cpKeys.add(e.effectId + ':' + e.layerIndex + ':' + e.cpIndex);
      }
    }
    if (cpKeys.size > 0) {
      selectedColorPoints.clear();
      for (const k of cpKeys) selectedColorPoints.add(k);
      syncColorPointSelection();
      return;
    }
  }

  // 效果预览粒子：框内点最多的效果被选中（框选选中效果后可整体移动）
  const ep = effectPickData();
  if (ep && ep.ids && ep.ids.length > 0) {
    const effHits = new Map();
    for (let i = 0; i < ep.ids.length; i++) {
      const s = projectToScreen(ep.positions[i * 3], ep.positions[i * 3 + 1], ep.positions[i * 3 + 2]);
      if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) {
        effHits.set(ep.ids[i], (effHits.get(ep.ids[i]) || 0) + 1);
      }
    }
    if (effHits.size > 0) {
      let bestId = null, bestN = -1;
      for (const [id, n] of effHits) if (n > bestN) { bestN = n; bestId = id; }
      selectEffect(state, bestId);
      state.selectedLayerIndex = -1;
      selectedColorPoints.clear();
      syncColorPointSelection();
      state.selected.clear();
      state.selectedGroup = null;
      state.selectedFunction = null;
      state.selectedText = null;
      state.selectedAudio = null;
      state.selectedCamera = null;
      syncSelectionClasses();
      refreshEffectsUI(true);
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
