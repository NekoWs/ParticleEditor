// 变换控制器（gizmo）与坐标工具：吸附、选中质心、移动/旋转 gizmo 的显示与命中检测、
// 屏幕/世界坐标换算、形状绘制（line/circle/rect）。gizmo 网格几何体在 scene.js 构建，
// 这里只管它的显示更新与交互判定。


import * as THREE from 'three';
import { state, SNAP_STEP, getFunction } from '../core/constants.js';
import { shiftHeld } from './input-state.js';
import { camera, controls, renderer, raycaster, pointer, pointsPick, gizmoGroup, gizmoRotateGroup, gizmoRingSegs, gizmoRingSegDirs, gizmoViewRing, gizmoFaces, gizmoArrows, gizmoScaleHandles, gizmoScalePlanes, GIZMO_SCALE_PLANE_DEFS, gizmoAxisHint, AXIS_RING_COLORS, RING_NORMALS, RING_SEG_ARC, GIZMO_FACE_DEFS, setWorldAxisVisible, setWorldAxisGlow, resetWorldAxisState, setMatColor } from '../scene/scene.js';
import { AXIS_COLORS, AXIS_VECTORS, modal, setGizmoHover, selectedOwnerId, selectedCameraForRotate, selectionHasDerived, derivedFxIdFromSelection, fxCurrentPos, hoverColor, currentSpinTarget, currentRotTarget, spinQuaternion } from './interaction.js';
import { currentVisual, orbitCenterAt, spinVectorAt } from '../core/animation.js';
import {
  GIZMO_SCREEN_SCALE as GIZMO_LAYOUT_SCREEN_SCALE, ARROW_HIT_LEN, arrowHeadAt,
  RING_HIT_PX, AXIS_HIT_PX, RING_RADIUS, VIEW_RING_RADIUS, RING_TUBE as RING_TUBE_BASE, VIEW_RING_TUBE as VIEW_TUBE_BASE,
} from '../core/gizmo-layout.js';
import { paletteNum } from '../core/palette.js';
import { ownerCurrentCentroid } from '../ui/tree.js';
import { cameraPoseAt, camOrientationQuaternion } from '../core/cameras.js';
import { getObject } from '../core/objects.js';
import { isEditableMode, modeTarget, selectedPointList, selectedPointCount, getElementMode, selectedVertList, selectedEdgeList, selectedFaceList } from '../core/modes.js';
import { editableMeshOfObject } from '../core/edit-mesh-ops.js';
import { meshEditWorldPositions } from '../scene/mesh-edit-overlay.js';
import { objectWorldPoints } from '../core/object-preview.js';
export function snapValue(v) {
  return Math.round(v / SNAP_STEP) * SNAP_STEP;
}

export function snapGrid(v) {
  return shiftHeld ? snapValue(v) : v;
}

// —— 变换方向轴 ——

export function selectionCentroid() {
  const sel = state.particles.filter(p => state.selected.has(p.id));
  if (sel.length === 0) return null;
  const c = [0, 0, 0];
  for (const p of sel) { const v = currentVisual(p).pos; c[0] += v[0]; c[1] += v[1]; c[2] += v[2]; }
  return [c[0] / sel.length, c[1] / sel.length, c[2] / sel.length];
}

// 公转模式下 gizmo 应定位到公转中心，并根据对象中心到公转中心的距离缩放。
// 仅当能唯一确定目标时返回；多选粒子无法唯一显示公转中心时回退普通 gizmo。
// 摄像机（camera: true）：定位到看向目标点、环半径 = 相机到目标距离（环经过摄像机），
// 但环管径动态收细，保持与其他 gizmo 一致的屏显线宽。
export function orbitGizmoTarget() {
  if (state.tool !== 'rotate') return null;
  const cam = selectedCameraForRotate();
  if (cam) {
    const pose = cameraPoseAt(cam.id, state.time);
    if (!pose) return null;
    return { objectCenter: pose.pos, orbitCenter: pose.target, camera: true };
  }
  if (state.rotMode !== 'orbit') return null;
  const fx = getFunction(state.selectedFunction);
  if (fx) {
    const objectCenter = fxCurrentPos(fx.id, state.time);
    const orbitCenter = orbitCenterAt('f:' + fx.id, state.time);
    return { objectCenter, orbitCenter };
  }
  const oid = selectedOwnerId();
  if (oid && (oid.startsWith('g:') || oid.startsWith('t:'))) {
    const objectCenter = ownerCurrentCentroid(oid, 'pos');
    const orbitCenter = orbitCenterAt(oid, state.time);
    return { objectCenter, orbitCenter };
  }
  const sel = state.particles.filter(p => state.selected.has(p.id));
  if (sel.length === 1) {
    const objectCenter = currentVisual(sel[0]).pos;
    const orbitCenter = orbitCenterAt(sel[0].id, state.time);
    return { objectCenter, orbitCenter };
  }
  return null;
}

// —— 变换控制器（gizmo） ——
// 五种视口工具各自的控制器（§13.1.3）：
//   move      → 三轴箭头 + 面移动器
//   rotate    → 三轴环 + 视图环
//   scale     → 三轴小方块（Blender 的缩放把手）+ 面手柄（同时缩该面内的两个轴）
//   transform → 上面三套一起显示（Blender 里把 Move/Rotate/Scale 三个 gizmo 同时打开）
//   select    → 不显示控制器
// 用世界坐标系（不随选中对象旋转）。**所有尺寸来自 core/gizmo-layout.js**，
// 命中判定与几何体用同一份数字，不会各自漂移。
export const GIZMO_SCREEN_SCALE = GIZMO_LAYOUT_SCREEN_SCALE;
export const TRANSFORM_TOOLS = ['move', 'rotate', 'scale', 'transform'];
export const _gizmoTmp = new THREE.Vector3();
// 拖拽中选中的控制器高亮：向白色混合 30%
export function gizmoHl(c) { return hoverColor(c); }


// 局部自转/局部公转模式下，旋转 gizmo 的轴向应跟随对象当前自转姿态。
// 摄像机旋转空间为局部时，环跟随摄像机「看向目标后」的朝向（lookAt + roll）；
// 拖动期间轴冻结（使用按下瞬间记录的 startQ），松开后随新朝向更新。
export function spinGizmoQuaternion() {
  if (state.tool !== 'rotate') return null;
  const cam = selectedCameraForRotate();
  if (cam) {
    if (modal && (modal.type === 'camera-rotate' || modal.type === 'camera-view-rotate') && modal.startQ) {
      return modal.startQ;
    }
    if (cam.rotSpace === 'world') return null;
    return camOrientationQuaternion(cam.id, state.time);
  }
  if (state.rotMode === 'orbit') {
    const t = currentRotTarget();
    if (!t || t.space !== 'local') return null;
  } else {
    const t = currentSpinTarget();
    if (!t || t.space !== 'local') return null;
  }
  const t = currentSpinTarget();
  if (!t) return null;
  const spin = spinVectorAt(t.prefix, state.time);
  if (spin[0] === 0 && spin[1] === 0 && spin[2] === 0) return null;
  return spinQuaternion(spin, t.space);
}

/**
 * 编辑模式下选中**网格元素**（顶点/边/面）的世界重心。
 *
 * gizmo 摆在这里（Blender 的中位点/选中中心）：用户报的「移动工具选中点或面后不会移动到中心」
 * 就是这个——早先只有「点云控制点」那条分支，网格元素选中时走了「物体原点」那条，
 * 于是箭头离正在改的顶点很远，拖起来没有手感。
 * 没选中元素时返回 null，调用方退回原来的分支（物体原点）。
 */
export function meshEditSelectionPivot() {
  if (!isEditableMode()) return null;
  const mode = getElementMode();
  const faces = mode === 'face' ? selectedFaceList() : [];
  const edges = mode === 'edge' ? selectedEdgeList() : [];
  const verts = mode === 'vertex' ? selectedVertList() : [];
  if (!faces.length && !edges.length && !verts.length) return null;
  const obj = modeTarget();
  if (!obj) return null;
  const m = editableMeshOfObject(obj);
  const w = meshEditWorldPositions(obj);
  if (!m || !w) return null;
  const idx = new Set();
  if (faces.length) for (const fi of faces) { const f = m.faces[fi]; if (f) for (const v of f) idx.add(v); }
  else if (edges.length) for (const k of edges) { const [a, b] = String(k).split(':').map(Number); idx.add(a); idx.add(b); }
  else for (const v of verts) idx.add(v);
  if (!idx.size) return null;
  let x = 0, y = 0, z = 0, n = 0;
  for (const i of idx) { x += w[i * 3]; y += w[i * 3 + 1]; z += w[i * 3 + 2]; n++; }
  return [x / n, y / n, z / n];
}

export function updateGizmo() {
  // 拼图模式 / 非移动、旋转工具：隐藏控制器
  if (document.body.classList.contains('puzzle-mode') || !TRANSFORM_TOOLS.includes(state.tool)) {
    gizmoGroup.visible = false;
    resetWorldAxisState();
    return;
  }
  let c = null;
  const cam = selectedCameraForRotate();
  if (cam && state.tool === 'rotate') {
    // 摄像机：旋转 gizmo 定位到看向目标点
    const pose = cameraPoseAt(cam.id, state.time);
    if (pose) c = pose.target;
  } else if (cam && state.tool === 'move') {
    // 摄像机：移动 gizmo 定位到摄像机当前位置
    const pose = cameraPoseAt(cam.id, state.time);
    if (pose) c = pose.pos;
  } else {
    const fx = getFunction(state.selectedFunction);
    if (fx) {
      // 函数对象：gizmo 跟随整体位置（center + 当前 pos 增量），随拖动/时间轴移动
      c = fxCurrentPos(fx.id, state.time);
    } else {
      const oid = selectedOwnerId();
      if (oid && (oid.startsWith('g:') || oid.startsWith('t:'))) c = ownerCurrentCentroid(oid, 'pos');
      else if (selectionHasDerived()) {
        // 派生粒子选中：gizmo 显示在所属函数对象中心
        const fxId = derivedFxIdFromSelection();
        if (fxId) c = fxCurrentPos(fxId, state.time);
      } else if (isEditableMode() && meshEditSelectionPivot()) {
        // 编辑模式：网格元素选中 → gizmo 落在选中元素的重心（见 meshEditSelectionPivot 的注释）
        c = meshEditSelectionPivot();
            } else if (isEditableMode() && selectedPointCount() > 0) {
        // 编辑模式：gizmo 落在**选中控制点的重心**上（Blender 的中位点）。
        // 落在物体原点上会让箭头离正在改的点很远，拖起来没有手感。
        const obj = modeTarget();
        if (obj) {
          const cloud = objectWorldPoints(obj, { timeMs: state.time });
          let n = 0, sx = 0, sy = 0, sz = 0;
          for (const i of selectedPointList()) {
            if (i < 0 || i >= cloud.count) continue;
            sx += cloud.positions[i * 3]; sy += cloud.positions[i * 3 + 1]; sz += cloud.positions[i * 3 + 2];
            n++;
          }
          if (n > 0) c = [sx / n, sy / n, sz / n];
        }
      } else if (isEditableMode()) {
        // 编辑模式但**没选中任何元素/控制点**：不显示 gizmo（用户要求）。
        // 这一条必须排在两个「有选中」的分支之后——否则它会把它们全挡住（编辑模式永远不显示）。
        // 也不能落到下面「物体原点」那条：箭头悬在物体中心，看着像选中了什么东西。
      } else if (!state.selected.size && state.selectedObject) {
        // v18 物体选中（且没有粒子选择）：gizmo 落在物体原点上。
        // 不这么做的话，用图元搭出来的场景里 gizmo 会藏起来——而物体模式下
        // 拖 gizmo 正是最直接的变换入口（§7.1）。
        const obj = getObject(state.selectedObject);
        if (obj && obj.transform && !obj.locked) c = obj.transform.pos.slice();
      } else c = selectionCentroid();
    }
  }
  if (!c) { gizmoGroup.visible = false; return; }
  gizmoGroup.visible = true;
  const orbitT = orbitGizmoTarget();
  if (orbitT) gizmoGroup.position.set(orbitT.orbitCenter[0], orbitT.orbitCenter[1], orbitT.orbitCenter[2]);
  else gizmoGroup.position.set(c[0], c[1], c[2]);
  gizmoGroup.rotation.set(0, 0, 0); // 移动控制器：世界朝向
  const spinQ = spinGizmoQuaternion();
  if (spinQ) gizmoRotateGroup.quaternion.copy(spinQ); // 局部自转：环跟随对象姿态
  else gizmoRotateGroup.quaternion.identity(); // 世界自转/公转：环保持世界朝向
  updateGizmoFrame();
  setGizmoHover(null, null, null, false);
}

// 环管径：默认值来自 gizmo-layout（与场景构建同一份）；摄像机模式按屏显线宽恒定动态收细。
const _lastRingTube = { ring: RING_TUBE_BASE, view: VIEW_TUBE_BASE };
// 动态重设环管径（重建 torus 几何；相对变化 <3% 时不重建）。摄像机环半径随「相机到
// 目标距离」放大，管径同步收细，使屏幕上的线宽与其他 gizmo 一致；退出摄像机模式时
// 恢复默认管径。
function setRingTubeWidths(ringTube, viewTube) {
  const last = _lastRingTube;
  const rel = (a, b) => Math.abs(a - b) / Math.max(b, 1e-9);
  if (rel(ringTube, last.ring) < 0.03 && rel(viewTube, last.view) < 0.03) return;
  last.ring = ringTube;
  last.view = viewTube;
  const zAxis = new THREE.Vector3(0, 0, 1);
  for (const ax of ['X', 'Y', 'Z']) {
    const align = new THREE.Quaternion().setFromUnitVectors(zAxis, new THREE.Vector3().fromArray(RING_NORMALS[ax]));
    gizmoRingSegs[ax].forEach((m, i) => {
      const geo = new THREE.TorusGeometry(RING_RADIUS, ringTube, 6, 6, RING_SEG_ARC);
      geo.rotateZ(i * RING_SEG_ARC);
      geo.applyQuaternion(align);
      m.geometry.dispose();
      m.geometry = geo;
    });
  }
  const vGeo = new THREE.TorusGeometry(VIEW_RING_RADIUS, viewTube, 10, 96);
  gizmoViewRing.geometry.dispose();
  gizmoViewRing.geometry = vGeo;
}

// 每帧调用：恒定屏幕大小 + 白环正对相机 + 轴环半圆环可见性（alpha 渐变防突变）
// 拖拽某个环时：隐藏其他圆环与视图环，选中环整环显示
export function updateGizmoFrame() {
  // 编辑模式下**显隐与位置都在这里对一次**：点选/取消元素只改选择域，不一定触发 updateGizmo，
  // 而 updateGizmo 那一侧又会因为「当时没有选中」把 gizmo 藏起来——只在那儿判显隐会导致
  // 「选中元素后 gizmo 不回来」（走查 §13.5-42/43 抓到的）。有选中就显示并跟到重心，没有就藏。
  if (isEditableMode()) {
    const ep = meshEditSelectionPivot();
    const usable = TRANSFORM_TOOLS.includes(state.tool) && !document.body.classList.contains('puzzle-mode');
    if (ep && usable) {
      gizmoGroup.position.set(ep[0], ep[1], ep[2]);
      gizmoGroup.visible = true;
    } else if (!ep && selectedPointCount() === 0) {
      gizmoGroup.visible = false;
    }
  }
  if (!gizmoGroup.visible) return;
  const c = gizmoGroup.position;
  // 恒定屏幕大小：用「沿视线方向的深度」补偿，抵消透视下 gizmo 偏离
  // 屏幕中心时的误差，使缩放/移动视角时 gizmo 屏幕尺寸真正不变。
  // toGizmo：相机 -> gizmo 中心；depth：gizmo 沿视线方向的深度（正数）
  const toGizmo = _gizmoTmp.set(c.x - camera.position.x, c.y - camera.position.y, c.z - camera.position.z);
  const viewDir = camera.getWorldDirection(new THREE.Vector3());
  const depth = Math.max(0.5, toGizmo.dot(viewDir));
  const orbitT = orbitGizmoTarget();
  if (orbitT) {
    // 公转模式：环半径 = 对象中心到公转中心的距离（环局部半径 0.5 → 缩放 2×距离）。
    // 摄像机拖动期间用按下瞬间的距离（轴/环半径冻结，避免拖动中环体再变化）。
    let dist = Math.hypot(
      orbitT.objectCenter[0] - orbitT.orbitCenter[0],
      orbitT.objectCenter[1] - orbitT.orbitCenter[1],
      orbitT.objectCenter[2] - orbitT.orbitCenter[2],
    );
    if (orbitT.camera && modal && (modal.type === 'camera-rotate' || modal.type === 'camera-view-rotate')
      && modal.startDist != null) {
      dist = modal.startDist;
    }
    gizmoGroup.scale.setScalar(Math.max(dist * 2, depth * GIZMO_SCREEN_SCALE));
  } else {
    gizmoGroup.scale.setScalar(depth * GIZMO_SCREEN_SCALE);
  }
  // 摄像机环随距离放大后，管径按屏显线宽恒定收细；其余模式恢复默认管径。
  if (orbitT && orbitT.camera) {
    const s = Math.max(gizmoGroup.scale.x, 1e-6);
    setRingTubeWidths(
      Math.max(0.0008, RING_TUBE_BASE * depth * GIZMO_SCREEN_SCALE / s),
      Math.max(0.0008, VIEW_TUBE_BASE * depth * GIZMO_SCREEN_SCALE / s),
    );
  } else {
    setRingTubeWidths(RING_TUBE_BASE, VIEW_TUBE_BASE);
  }
  gizmoRotateGroup.scale.setScalar(1);
  // 外部视图环：始终正对摄像头（环面垂直于视线）
  gizmoViewRing.lookAt(camera.position);
  // 面移动器：固定朝向该面（构建时已设定），不做 billboard

  const m = modal;
  const isGrab = m && (m.type === 'grab' || m.type === 'fx-grab' || m.type === 'camera-grab' || m.type === 'obj-grab');
  const rotDragging = m && (m.type === 'rotate' || m.type === 'group-rotate' || m.type === 'fx-rotate'
    || m.type === 'view-rotate' || m.type === 'group-view-rotate' || m.type === 'fx-view-rotate'
    || m.type === 'camera-rotate' || m.type === 'camera-view-rotate' || m.type === 'obj-rotate'
    || m.type === 'pt-rotate');
  const scaleDragging = m && (m.type === 'scale' || m.type === 'fx-scale' || m.type === 'obj-scale' || m.type === 'pt-scale');
  const viewDragging = rotDragging && (m.type === 'view-rotate' || m.type === 'group-view-rotate'
    || m.type === 'fx-view-rotate' || m.type === 'camera-view-rotate');
  const camDir = toGizmo.clone().negate().normalize(); // gizmo -> 相机方向（环可见性判据）

  // 三件控制器各按自己在哪些工具下可见（「变换」工具三件全开）
  const showMove = state.tool === 'move' || state.tool === 'transform';
  const showRotate = state.tool === 'rotate' || state.tool === 'transform';
  const showScale = state.tool === 'scale' || state.tool === 'transform';

  // 箭头：柱身在「移动」与「缩放」下都要画（缩放靠它连到小方块），锥头只有移动/变换显示；
  // 锥头位置按工具切换，实现「变换工具下箭头悬空」。
  const headAt = arrowHeadAt(state.tool);
  for (const ax of ['X', 'Y', 'Z']) {
    const a = gizmoArrows[ax];
    a.group.visible = showMove || showScale;
    a.shaft.visible = true;
    a.head.visible = showMove;
    a.head.position.y = headAt;
  }
  for (const h of Object.values(gizmoScaleHandles)) h.group.visible = showScale;
  for (const p of Object.values(gizmoScalePlanes)) p.visible = showScale;
  for (const f of Object.values(gizmoFaces)) f.visible = showMove;

  if (rotDragging) {
    // 旋转拖拽：选中轴环整环显示并高亮；其他环与白环隐藏
    for (const ax of ['X', 'Y', 'Z']) {
      const active = showRotate && !viewDragging && m.axisKey === ax;
      for (const seg of gizmoRingSegs[ax]) {
        seg.visible = active;
        seg.material.opacity = 1;
        seg.material.color.set(active ? gizmoHl(AXIS_RING_COLORS[ax]) : AXIS_RING_COLORS[ax]);
      }
    }
    gizmoViewRing.visible = showRotate && viewDragging;
    // 视图环：拖拽中高亮用强调色，平时用前景色
    setMatColor(gizmoViewRing.material, viewDragging ? paletteNum('accent') : paletteNum('text'));
  } else if (scaleDragging) {
    // 缩放拖拽：环与视图环隐藏；被拖的轴方块（或面手柄）高亮，其余保持轴色。
    // 柱身跟着一起高亮——它在这套 gizmo 里就是「中心 → 方块」的那根连线。
    for (const ax of ['X', 'Y', 'Z']) for (const seg of gizmoRingSegs[ax]) seg.visible = false;
    gizmoViewRing.visible = false;
    for (const ax of ['X', 'Y', 'Z']) {
      const a = gizmoArrows[ax];
      setMatColor(a.shaft.material, m.axisKey === ax ? gizmoHl(AXIS_COLORS[ax]) : AXIS_COLORS[ax]);
      setMatColor(a.head.material, AXIS_COLORS[ax]);
    }
    for (const [ax, h] of Object.entries(gizmoScaleHandles)) {
      setMatColor(h.cube.material, m.axisKey === ax ? gizmoHl(AXIS_COLORS[ax]) : AXIS_COLORS[ax]);
    }
    for (const [name, p] of Object.entries(gizmoScalePlanes)) {
      const col = GIZMO_SCALE_PLANE_DEFS[name].color;
      setMatColor(p.material, m.face === name ? gizmoHl(col) : col);
    }
  } else if (isGrab) {
    // 移动拖拽：选中箭头/面高亮；环与视图环隐藏
    for (const ax of ['X', 'Y', 'Z']) for (const seg of gizmoRingSegs[ax]) seg.visible = false;
    gizmoViewRing.visible = false;
    for (const ax of ['X', 'Y', 'Z']) {
      const a = gizmoArrows[ax];
      const col = m.axis === ax ? gizmoHl(AXIS_COLORS[ax]) : AXIS_COLORS[ax];
      setMatColor(a.shaft.material, col);
      setMatColor(a.head.material, col);
    }
    for (const [name, f] of Object.entries(gizmoFaces)) {
      setMatColor(f.material, m.face === name ? gizmoHl(GIZMO_FACE_DEFS[name].color) : GIZMO_FACE_DEFS[name].color);
    }
  } else {
    // 非拖拽：只显示「从相机能看到」的半圆环（本地坐标轴，应用对象旋转）。
    // 仅当视角位于该坐标轴上（视线沿轴，|n·camDir| 接近 1）才整环显示；
    // 否则按角度隐藏位于「球体」后方的半边弧线（径向朝向相机一侧显示）。
    const rotQ = gizmoRotateGroup.quaternion;
    for (const ax of ['X', 'Y', 'Z']) {
      const n = new THREE.Vector3().fromArray(RING_NORMALS[ax]).applyQuaternion(rotQ);
      const align = Math.abs(n.dot(camDir));
      const faceOn = align > 0.999; // 只有几乎正对该轴（视线沿轴）才整环显示
      const segs = gizmoRingSegs[ax], dirs = gizmoRingSegDirs[ax];
      for (let i = 0; i < segs.length; i++) {
        const d = dirs[i].clone().applyQuaternion(rotQ).dot(camDir);
        const t = THREE.MathUtils.clamp(d / 0.03, 0, 1); // 更窄的过渡带，后半弧线严格隐藏
        const half = t * t * (3 - 2 * t); // 平滑半边
        const op = showRotate ? (faceOn ? 1 : half) : 0;
        segs[i].visible = op > 0.02;
        segs[i].material.opacity = op;
      }
    }
    gizmoViewRing.visible = showRotate;
  }

  // 操作轴提示线：拖拽移动/旋转/缩放的某个轴时，在 gizmo 中心画一条高亮轴线（与移动线同粗）
  const hintAxis = m && m.axisKey;
  if (hintAxis && (isGrab || rotDragging || scaleDragging)) {
    gizmoAxisHint.visible = true;
    const baseDir = new THREE.Vector3().fromArray(AXIS_VECTORS[hintAxis]);
    // 旋转时提示线沿本地轴；移动时沿世界轴
    const dir = rotDragging ? baseDir.applyQuaternion(gizmoRotateGroup.quaternion) : baseDir;
    gizmoAxisHint.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    setMatColor(gizmoAxisHint.material, gizmoHl(AXIS_COLORS[hintAxis]));
  } else {
    gizmoAxisHint.visible = false;
  }
}

// —— 坐标工具 ——

export function screenToNdc(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
}

// —— 视图绘制平面 ——
// 粒子绘制一律在「过轨道枢轴（controls.target）、垂直于相机朝向」的平面上进行，
// u/v 基 = 相机右/上向量。拖动期间相机被锁定，整笔内平面参数稳定。
const _viewN = new THREE.Vector3(), _viewU = new THREE.Vector3(), _viewV = new THREE.Vector3(), _viewA = new THREE.Vector3();
const _viewRel = new THREE.Vector3();

export function viewPlaneInfo() {
  camera.getWorldDirection(_viewN);
  _viewU.crossVectors(_viewN, camera.up);
  // 视线近乎竖直时 cross 退化，退回世界 X 轴作右向量
  if (_viewU.lengthSq() < 1e-10) _viewU.set(1, 0, 0);
  _viewU.normalize();
  _viewV.crossVectors(_viewU, _viewN).normalize();
  _viewA.set(controls.target.x, controls.target.y, controls.target.z);
  return {
    plane: new THREE.Plane(_viewN, -_viewN.dot(_viewA)),
    anchor: _viewA.clone(),
    u: _viewU.clone(),
    v: _viewV.clone(),
  };
}

export function planePointAt(clientX, clientY) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  const hit = new THREE.Vector3();
  return raycaster.ray.intersectPlane(viewPlaneInfo().plane, hit) ? hit : null;
}

// 让指定轴发光（轴视图切换脉冲用）：显示并变亮（透过网格线也能看到）
export function setAxisGlow(axes, glow) {
  for (const axis of axes) {
    setWorldAxisVisible(axis, true);
    setWorldAxisGlow(axis, glow);
  }
}

export function restoreAxisColors() { resetWorldAxisState(); }

export function pickParticleAt(clientX, clientY) {
  screenToNdc(clientX, clientY);
  raycaster.setFromCamera(pointer, camera);
  // 世界空间阈值随相机距离换算，使屏幕上的点击容差固定（约 8px），
  // 避免放大后误选邻近粒子、缩小后点不中粒子。
  const rect = renderer.domElement.getBoundingClientRect();
  const dist = Math.max(0.1, camera.position.distanceTo(controls.target));
  const worldPerPx = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.max(1, rect.height);
  raycaster.params.Points.threshold = Math.max(0.02, Math.min(0.5, 8 * worldPerPx));
  const hits = raycaster.intersectObject(pointsPick);
  const hit = hits[0];
  if (!hit) return -1;
  const idx = hit['index'];
  return typeof idx === 'number' ? idx : -1;
}

export function particleAt(index) { return state.particles[index] || null; }

/**
 * 在一组世界坐标点里挑离光标最近的一个（阈值按**屏幕像素**算）。命中返回下标，否则 -1。
 *
 * 为什么不用射线求交（`pickParticleAt` 那套）：控制点没有自己的拾取网格，
 * 而且编辑模式要的是「离光标最近的点」——Blender 的编辑模式也是这个语义，
 * 不要求视线先打到它前面没有遮挡。
 */
const _cpVec = new THREE.Vector3();
export function pickPointInCloud(positions, count, clientX, clientY, maxPx = 10) {
  if (!positions || !count) return -1;
  const rect = renderer.domElement.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  let best = -1, bestD = maxPx;
  for (let i = 0; i < count; i++) {
    _cpVec.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]).project(camera);
    // 相机背后的点投影后会落回屏幕范围内（|z| > 1）：不排除的话会出现
    // 「点空白处却选中了物体背面的控制点」。
    if (_cpVec.z < -1 || _cpVec.z > 1) continue;
    const sx = (_cpVec.x + 1) / 2 * rect.width;
    const sy = (1 - _cpVec.y) / 2 * rect.height;
    const d = Math.hypot(px - sx, py - sy);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// 世界点 → 画布像素坐标。`z` 是 NDC 深度：|z| > 1 表示点在相机背后/裁剪面外，
// 调用方（控制点点选、走查脚本）要靠它排除「投影后落回屏幕内」的物体背面的点。
export function projectToScreen(x, y, z) {
  const v = new THREE.Vector3(x, y, z).project(camera);
  const rect = renderer.domElement.getBoundingClientRect();
  return { x: (v.x + 1) / 2 * rect.width, y: (1 - v.y) / 2 * rect.height, z: v.z };
}

export function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// 世界点 → 视图平面 UV（相对锚点、沿相机右/上轴的坐标）
export function worldToUV(p) {
  const info = viewPlaneInfo();
  _viewRel.set(p.x - info.anchor.x, p.y - info.anchor.y, p.z - info.anchor.z);
  return [_viewRel.dot(info.u), _viewRel.dot(info.v)];
}

// 视图平面 UV → 世界坐标
export function viewToWorld(u, v) {
  const info = viewPlaneInfo();
  return [
    info.anchor.x + info.u.x * u + info.v.x * v,
    info.anchor.y + info.u.y * u + info.v.y * v,
    info.anchor.z + info.u.z * u + info.v.z * v,
  ];
}

