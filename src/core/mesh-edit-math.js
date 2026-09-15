// 网格元素变换的**纯数学**：世界空间的位移/缩放/旋转 → 局部顶点数组。
//
// 为什么单独一个模块：这些算式的调用点在 `interaction/interaction.js`，而那个文件顶层会建
// WebGLRenderer（node 环境下 import 不了），于是视口里最关键的一段几何换算**一行都测不到**。
// 第 62 轮就栽在这里：写成了 `local[0]`/`local[1]`——`worldDeltaToLocal` 返回的是
// `THREE.Vector3`，它**没有下标访问**，取到 `undefined`，顶点被写成 `NaN`，
// 视口里网格整块消失；而当时单元测试全绿（1087 条都碰不到这条路）。
//
// 所以这里的约定是：**进出都是普通数组**（`[[x,y,z], …]`），矩阵是唯一的 three 对象。
// 调用点因此不可能再写出「把 Vector3 当下标用」这种错。
//
// 变换口径（与 Blender 一致）：
//   - 位移：世界位移 → 用世界矩阵的逆变成**局部位移**（只对方向有效，不含平移）；
//   - 缩放/旋转：把局部点变到世界 → 绕**世界枢轴**缩放/旋转 → 变回局部。
//     枢轴是选中元素的世界重心（`meshSelectionWorldCentroid`）。

import * as THREE from 'three';

/** 取世界矩阵的逆（调用方一帧里连着用两次时，自己 clone 一份即可） */
function inverseOf(worldMatrix) {
  return worldMatrix.clone().invert();
}

function vec3(a) { return new THREE.Vector3(a[0], a[1], a[2]); }

/**
 * 按世界位移移动一组局部顶点。
 *
 * @param {number[][]} pts 局部顶点（每项 `[x,y,z]`）
 * @param {number[]} worldDelta 世界位移 `[dx,dy,dz]`
 * @param {THREE.Matrix4} worldMatrix 物体（含祖先）的世界矩阵
 * @returns {number[][]} 新的局部顶点
 */
export function moveVertsByWorldDelta(pts, worldDelta, worldMatrix) {
  const inv = inverseOf(worldMatrix);
  // 纯方向变换：先看原点被搬到哪儿，再把「平移那一份」减掉。
  // 世界矩阵里带缩放/旋转时，逆矩阵对位移的作用就是「世界方向 → 局部方向」。
  const zero = new THREE.Vector3(0, 0, 0).applyMatrix4(inv);
  const d = vec3(worldDelta).applyMatrix4(inv).sub(zero);
  return pts.map((p) => [p[0] + d.x, p[1] + d.y, p[2] + d.z]);
}

/**
 * 绕世界枢轴按**每个世界轴各自的系数**缩放一组局部顶点。
 *
 * @param {number[][]} pts
 * @param {number[]} centroidWorld 世界空间枢轴
 * @param {number[]} axes 三个世界轴的缩放系数（轴约束时未选中的轴传 1）
 * @param {THREE.Matrix4} worldMatrix
 */
export function scaleVerts(pts, centroidWorld, axes, worldMatrix) {
  const inv = inverseOf(worldMatrix);
  const c = vec3(centroidWorld);
  return pts.map((p) => {
    const w = vec3(p).applyMatrix4(worldMatrix).sub(c);
    const scaled = new THREE.Vector3(c.x + w.x * axes[0], c.y + w.y * axes[1], c.z + w.z * axes[2]);
    const back = scaled.applyMatrix4(inv);
    return [back.x, back.y, back.z];
  });
}

/**
 * 绕「过世界枢轴、方向为 axisWorld」的轴旋转一组局部顶点。
 *
 * @param {number[][]} pts
 * @param {number[]} centroidWorld 世界空间枢轴
 * @param {number[]} axisWorld 世界空间旋转轴（内部会归一化）
 * @param {number} angleRad 旋转角（弧度）
 * @param {THREE.Matrix4} worldMatrix
 */
export function rotateVerts(pts, centroidWorld, axisWorld, angleRad, worldMatrix) {
  const inv = inverseOf(worldMatrix);
  const c = vec3(centroidWorld);
  const q = new THREE.Quaternion().setFromAxisAngle(vec3(axisWorld).normalize(), angleRad);
  return pts.map((p) => {
    const back = vec3(p).applyMatrix4(worldMatrix).sub(c).applyQuaternion(q).add(c).applyMatrix4(inv);
    return [back.x, back.y, back.z];
  });
}
