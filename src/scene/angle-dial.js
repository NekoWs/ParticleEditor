// 场景里的角度盘（设计依据 docs/editor-v18-design.md §13.1.1）。
//
// ## 为什么是 3D 的
//
// 盘要画在**旋转轴所在的那个平面**上：绕 Y 轴转，盘就立在 XZ 平面上；
// 相机斜看过去，盘是被透视压扁的椭圆。这才让人一眼看出「我在绕哪个轴转」——
// 一个永远正对摄像机的屏幕浮层做不到这一点（它在绕任何轴时长得都一样）。
//
// ## 朝向与角度同源
//
// 盘面的局部坐标直接取 `interaction.js` 算角度用的基：**局部 X = u、局部 Y = v、局部 Z = 轴**。
// 那边的角度是 `atan2(·v, ·u)`（从 u 转向 v 为正），所以盘上的 0° 就是 u 方向，
// 指针指到 `startAngle + 已转角度` 就是物体真正转到的方向。读数、指针、弧三者同源，
// 不需要任何换算——这是把它做成 3D 之后顺带拿到的正确性。
//
// ## 屏幕恒定大小
//
// 盘的世界半径每帧按 `目标像素半径 × 视线深度 / focalLengthPx` 缩放，
// 于是无论物体多远，盘在屏幕上都是同样大小（与 gizmo 的 `GIZMO_SCREEN_SCALE` 同一套思路，
// 只是这里直接由像素半径与焦距算比值，不用另定一个魔数）。

import * as THREE from 'three';
import { scene } from './scene.js';
import { camera, focalLengthPx } from './scene.js';
import { dialTicks, dialArcPoints, dialNeedle, DIAL_RADIUS_PX } from '../core/modal-hud.js';

let group = null;
let ticksObj = null;
let arcObj = null;
let needleObj = null;
let rimObj = null;

// 弧与指针的几何每帧重建：段数固定，直接改 buffer 内容，避免反复 new BufferGeometry
const ARC_MAX_POINTS = 96;
let arcBuf = null;
let needleBuf = null;

// 盘面基（u、v、轴），show 时定下，update 只用角度
let startDeg = 0;

// 复用向量：updateAngleDialFrame 每帧调用，不能每帧 new
const _dir = new THREE.Vector3();

function lineMaterial(color, opacity, width) {
  return new THREE.LineBasicMaterial({
    color, transparent: true, opacity,
    // 盘要能在物体前面显示（Blender 的旋转盘也是压在几何上的），否则半埋在模型里读不出来
    depthTest: false, depthWrite: false,
  });
}

/** 建盘。幂等——重复调用只补缺失的节点。 */
export function initAngleDial() {
  if (group) return group;
  group = new THREE.Group();
  group.name = 'angleDial';
  group.renderOrder = 30;
  group.visible = false;

  // 刻度：静态，建一次。局部半径 1，每帧用 group.scale 做屏幕恒定。
  const segs = [];
  for (const tk of dialTicks({ radius: 1 })) segs.push(tk.x1, tk.y1, 0, tk.x2, tk.y2, 0);
  const tickGeo = new THREE.BufferGeometry();
  tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
  ticksObj = new THREE.LineSegments(tickGeo, lineMaterial(0x9da0a8, 0.85));
  ticksObj.renderOrder = 30;
  group.add(ticksObj);

  // 外圈：一条细圆环，让盘面在斜视角下也能看出是个圆而不是一段弧
  const rimPts = [];
  for (const q of dialArcPoints(0, 360, 1, { maxStep: 3.75 })) rimPts.push(q[0], q[1], 0);
  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute('position', new THREE.Float32BufferAttribute(rimPts, 3));
  rimObj = new THREE.Line(rimGeo, lineMaterial(0x9da0a8, 0.35));
  rimObj.renderOrder = 30;
  group.add(rimObj);

  arcBuf = new Float32Array(ARC_MAX_POINTS * 3);
  const arcGeo = new THREE.BufferGeometry();
  arcGeo.setAttribute('position', new THREE.BufferAttribute(arcBuf, 3));
  arcGeo.setDrawRange(0, 0);
  arcObj = new THREE.Line(arcGeo, lineMaterial(0x3574f0, 1));
  arcObj.renderOrder = 31;
  group.add(arcObj);

  needleBuf = new Float32Array(2 * 3);
  const needleGeo = new THREE.BufferGeometry();
  needleGeo.setAttribute('position', new THREE.BufferAttribute(needleBuf, 3));
  needleObj = new THREE.Line(needleGeo, lineMaterial(0x3574f0, 1));
  needleObj.renderOrder = 31;
  group.add(needleObj);

  scene.add(group);
  return group;
}

/**
 * 显示角度盘。
 * @param {number[]} pivot 世界坐标枢轴
 * @param {number[]} axis  旋转轴（单位向量）
 * @param {number[]|THREE.Vector3} [u] 盘面基第一轴（缺省时由轴推一组稳定的垂直基）
 * @param {number[]|THREE.Vector3} [v] 盘面基第二轴
 * @param {number} [startDeg] 拖动起点在 (u,v) 基下的角度（度）；指针 = startDeg + 已转角度
 */
export function showAngleDial(pivot, axis, u, v, startDegDeg) {
  initAngleDial();
  if (!group || !pivot || !axis) return;
  const n = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (n.lengthSq() < 1e-12) return;
  n.normalize();
  // 基既可能是数组也可能是 THREE.Vector3（模态里存的是后者）。
  // 早先只按下标读，Vector3 的 [0] 是 undefined → 退化成一个零基 → 盘的姿态变成单位矩阵：
  // 盘照样画出来了、刻度也在，但**没有立在旋转轴上**（走查对着轴比对才抓到）。
  const toVec = (x) => {
    if (!x) return null;
    const c = Array.isArray(x) ? x : [x.x, x.y, x.z];
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(c[2])) return null;
    const out = new THREE.Vector3(c[0], c[1], c[2]);
    return out.lengthSq() > 1e-12 ? out.normalize() : null;
  };
  let uu = toVec(u);
  let vv = toVec(v);
  if (!uu || !vv) {
    // 没有可用的基（视线轴旋转那种）：取一组与轴垂直的稳定基
    const helper = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    uu = new THREE.Vector3().crossVectors(helper, n).normalize();
    vv = new THREE.Vector3().crossVectors(n, uu).normalize();
  }
  // 局部 X = u、局部 Y = v、局部 Z = u × v：让盘面的角度与 angleInBasis 完全同源。
  // 只在 u/v 已经正交时 u×v 才等于轴；不正交就用 u 与轴重新正交化（避免盘被斜切）。
  let z = new THREE.Vector3().crossVectors(uu, vv);
  if (z.lengthSq() < 1e-9) z.copy(n);
  z.normalize();
  vv = new THREE.Vector3().crossVectors(z, uu).normalize();
  const m = new THREE.Matrix4().makeBasis(uu, vv, z);
  group.quaternion.setFromRotationMatrix(m);
  group.position.set(pivot[0], pivot[1], pivot[2]);
  group.visible = true;
  startDeg = Number(startDegDeg) || 0;
  updateAngleDial(0);
}

/** 刷新盘的指针与弧（`deltaDeg` = 相对拖动起点已转过的度数，与读数同一个值） */
export function updateAngleDial(deltaDeg) {
  if (!group || !group.visible) return;
  const delta = Number(deltaDeg) || 0;
  const to = startDeg + delta;

  // 弧：从起点扫到当前，跨度就是读数
  const pts = dialArcPoints(startDeg, to, 1, { maxStep: 4 }).slice(0, ARC_MAX_POINTS);
  for (let k = 0; k < pts.length; k++) {
    arcBuf[k * 3] = pts[k][0];
    arcBuf[k * 3 + 1] = pts[k][1];
    arcBuf[k * 3 + 2] = 0;
  }
  arcObj.geometry.setDrawRange(0, pts.length);
  arcObj.geometry.attributes.position.needsUpdate = true;
  arcObj.visible = pts.length >= 2;

  const nd = dialNeedle(to, 1);
  needleBuf[0] = nd.x1; needleBuf[1] = nd.y1; needleBuf[2] = 0;
  needleBuf[3] = nd.x2; needleBuf[4] = nd.y2; needleBuf[5] = 0;
  needleObj.geometry.attributes.position.needsUpdate = true;
}

/**
 * 每帧调用：按「目标像素半径 ÷ 焦距 × 视线深度」缩放，保持屏幕尺寸恒定。
 * 必须在相机更新之后调用（否则用的是上一帧的相机位置，快速平移时会抖）。
 */
export function updateAngleDialFrame() {
  if (!group || !group.visible) return;
  const v = group.position.clone().sub(camera.position);
  const depth = Math.max(0.05, v.dot(camera.getWorldDirection(_dir)));
  const f = Math.max(1, focalLengthPx());
  group.scale.setScalar((DIAL_RADIUS_PX * depth) / f);
}

export function hideAngleDial() {
  if (group) group.visible = false;
}

export function angleDialVisible() { return !!(group && group.visible); }

/** 走查/测试用：当前盘的姿态与缩放快照 */
export function angleDialState() {
  if (!group) return null;
  const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion);
  return {
    visible: group.visible,
    position: [group.position.x, group.position.y, group.position.z],
    localZ: [zAxis.x, zAxis.y, zAxis.z],
    scale: group.scale.x,
    arcPoints: arcObj ? arcObj.geometry.drawRange.count : 0,
    ticks: ticksObj ? ticksObj.geometry.attributes.position.count / 2 : 0,
  };
}

/** 纯测试用：丢掉建的 Three 对象（下次调用会重建） */
export function _resetAngleDial() {
  if (group && group.parent) group.parent.remove(group);
  group = null; ticksObj = null; arcObj = null; needleObj = null; rimObj = null;
  arcBuf = null; needleBuf = null; startDeg = 0;
}
