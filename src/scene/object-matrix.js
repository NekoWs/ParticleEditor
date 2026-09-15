// 物体（含全部祖先）的世界矩阵：由内到外依次左乘各自的 T·R·S。
//
// 单独一个模块的原因：`core/object-preview.js` 的 `localToWorld` 与
// `core/geometry-primitives.js` 的 `applyObjectTransform` 各有一套「局部 → 世界」口径，
// 而**视口侧的几何操作**（控制点拖拽换算、选中描边的摆放）需要的是一个矩阵。
// 把这一份抽出来，避免第三、第四份手写实现慢慢分岔。
//
// 口径（三处必须一致）：
//   - 变换顺序：先按分量缩放、再按 extrinsic XYZ 旋转（等价 THREE 的 'ZYX'）、最后平移；
//   - 谁承担平移：预览与描边要完整矩阵；导出只把 `transform.pos` 写成函数对象的 `center`，
//     所以导出那条路用的是 `applyObjectTransform`（不含平移）。

import * as THREE from 'three';
import { getObject } from '../core/objects.js';

const DEG2RAD = Math.PI / 180;

/** 单层的 T·R·S 矩阵 */
export function localMatrixOf(obj) {
  const t = obj && obj.transform;
  if (!t) return new THREE.Matrix4();
  return new THREE.Matrix4().compose(
    new THREE.Vector3(t.pos[0], t.pos[1], t.pos[2]),
    // rot 是 extrinsic XYZ（先 X 再 Y 再 Z），等价 THREE 的 'ZYX'
    new THREE.Quaternion().setFromEuler(new THREE.Euler(
      t.rot[0] * DEG2RAD, t.rot[1] * DEG2RAD, t.rot[2] * DEG2RAD, 'ZYX')),
    new THREE.Vector3(t.scl[0], t.scl[1], t.scl[2]),
  );
}

/**
 * 物体（含全部祖先）的世界矩阵：M_根 · … · M_父 · M_本物体（**矩阵继承**，§4.2）。
 * `chain` 是由内到外的，所以要从末尾（根）开始左乘。
 * @param {object} obj
 * @returns {THREE.Matrix4}
 */
export function objectWorldMatrix(obj) {
  const chain = [];
  let cur = obj;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parent == null ? null : getObject(cur.parent);
  }
  const m = new THREE.Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) m.multiply(localMatrixOf(chain[i]));
  return m;
}

/** 层级变换签名：世界矩阵会随任一祖先变，缓存键必须把整条链算进去 */
export function hierarchyTransformKey(obj) {
  const parts = [];
  let cur = obj;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const t = cur.transform;
    parts.push(t ? t.pos.join(',') + '|' + t.rot.join(',') + '|' + t.scl.join(',') : '-');
    cur = cur.parent == null ? null : getObject(cur.parent);
  }
  return parts.join('/');
}
