// 选中物体的描边（对齐 Blender 的「选中物体有一圈橙色轮廓」）。
//
// ## 为什么是「橙色棱线」而不是屏幕空间轮廓
//
// 视口里的物体是**一团 billboard 点云**（所有物体合批成一份 InstancedMesh），
// 既没有实体表面、也没有 per-object 的 Three 对象，所以 Blender 那种屏幕空间剪影轮廓
// 需要引入 EffectComposer + OutlinePass（会改渲染管线、透明舞台背景有变黑的风险）。
// 而用户给的参考图里，被选中的盒子呈现的正是**橙色棱线 + 半透明面**——
// 也就是「描出物体的硬边」，用 `EdgesGeometry` 就能做，零新依赖、不动渲染管线。
//
// ## 两条落地细节
//
// 1. **有几何的物体走它的硬边**：图元 / 网格资产物体的求值结果里有 `geometry`
//    （局部坐标的顶点+索引）。`EdgesGeometry(geo, 1°)` 只保留二面角大于阈值的边，
//    于是立方体拿到的是 12 条棱（每张面上的三角化对角线因为共面被丢掉）——正是想要的。
//    **图 / 发射器物体没有几何**（求值结果里 `geometry` 为 null），退化到点云包围盒的 12 条棱：
//    至少让「选中了谁」看得见，而不是什么都不画。
// 2. **不做逐帧重建**：按「物体 id + 求值指纹 + 整条祖先链的变换」做键，
//    没变就直接返回。大点云的包围盒是 O(n)，所以这个键是必须的。
//
// 描边的顶点在**世界坐标**（建几何时就变换过去），所以这条线不挂在物体层级下——
// 物体没有对应的 Three 对象可挂。

import * as THREE from 'three';
import { state } from '../core/constants.js';
import { isEditableMode } from '../core/modes.js';
import { getObject } from '../core/objects.js';
import { evalObject, paramFingerprint } from '../core/object-eval.js';
import { objectWorldPoints } from '../core/object-preview.js';
import { paletteNum, onPaletteChange } from '../core/palette.js';
import { scene, setMatColor } from './scene.js';
import { objectWorldMatrix, hierarchyTransformKey } from './object-matrix.js';

// renderOrder：在网格(0)/世界轴(20) 之上、gizmo(49..53) 之下——
// 描边属于「场景内容」，不该盖住控制器。
export const OUTLINE_RENDER_ORDER = 21;

export const selectionOutline = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({
    color: paletteNum('orange'),
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    // 关掉深度测试：点云本身不写深度，开着它描边会被自己那团点挡住一半，看着像断线
    depthTest: false,
  }),
);
selectionOutline.renderOrder = OUTLINE_RENDER_ORDER;
selectionOutline.frustumCulled = false;   // 顶点在世界坐标里，包围球每帧变，交给它算不如不算
selectionOutline.visible = false;
selectionOutline.name = 'selection-outline';
scene.add(selectionOutline);

onPaletteChange(() => setMatColor(selectionOutline.material, paletteNum('orange')));

/** 由局部几何（positions + indices）生成世界坐标的硬边线段 */
function edgePositionsFromGeometry(geometry, matrix) {
  const src = new THREE.BufferGeometry();
  src.setAttribute('position', new THREE.BufferAttribute(geometry.positions, 3));
  src.setIndex(new THREE.BufferAttribute(geometry.indices, 1));
  const edges = new THREE.EdgesGeometry(src, 1);
  const pos = edges.getAttribute('position');
  const out = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(matrix);
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
  }
  src.dispose();
  edges.dispose();
  return out;
}

/** 没有几何的物体（图 / 发射器 / 点云）：用世界点云的包围盒代替 */
function edgePositionsFromBounds(obj) {
  const pts = objectWorldPoints(obj, { timeMs: state.time });
  if (!pts.count) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.count; i++) {
    const x = pts.positions[i * 3], y = pts.positions[i * 3 + 1], z = pts.positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  // 退化成一维（平面/直线点云）时给一个最小厚度，否则包围盒是零体积的片，看不见
  const MIN = 1e-3;
  const w = Math.max(MIN, maxX - minX), h = Math.max(MIN, maxY - minY), d = Math.max(MIN, maxZ - minZ);
  const box = new THREE.BoxGeometry(w, h, d);
  box.translate((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const edges = new THREE.EdgesGeometry(box);
  const pos = edges.getAttribute('position');
  const out = new Float32Array(pos.count * 3);
  out.set(pos.array.subarray(0, pos.count * 3));
  box.dispose();
  edges.dispose();
  return out;
}

let lastKey = null;

/** 当前该描边的物体：选中的那个；不可见就不描 */
function outlineTarget() {
  // **编辑模式不画这条橙色描边**：进编辑模式后「选中」由网格覆盖层（顶点/边/选中面）表达，
  // 再套一圈橙色棱线会和覆盖层/选中面叠在一起——用户报的「没选中任何东西整块也是橙色」
  // 就是这条描边叠在压暗后的粒子上（Blender 进编辑模式也不显示物体描边）。
  if (isEditableMode()) return null;
  const obj = state.selectedObject ? getObject(state.selectedObject) : null;
  if (!obj || obj.visible === false) return null;
  return obj;
}

function outlineKey(obj) {
  return [
    obj.id,
    obj.meshAsset || '-',
    paramFingerprint(obj, { timeMs: state.time }),
    hierarchyTransformKey(obj),
  ].join('§');
}

/**
 * 每帧调用（键没变就是一次字符串比较，开销可忽略）。
 * @param {boolean} [force] 忽略缓存强制重建（主题切换/几何资产改动后可用）
 */
export function updateSelectionOutline(force = false) {
  const obj = outlineTarget();
  if (!obj) {
    selectionOutline.visible = false;
    lastKey = null;
    return false;
  }
  const key = outlineKey(obj);
  if (!force && key === lastKey) { selectionOutline.visible = true; return false; }
  lastKey = key;

  const ev = evalObject(obj, { timeMs: state.time });
  const matrix = objectWorldMatrix(obj);
  let positions = null;
  if (ev && ev.geometry && ev.geometry.triangleCount > 0) {
    positions = edgePositionsFromGeometry(ev.geometry, matrix);
  } else {
    positions = edgePositionsFromBounds(obj);
  }
  if (!positions || positions.length < 6) {
    selectionOutline.visible = false;
    return false;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  selectionOutline.geometry.dispose();
  selectionOutline.geometry = geo;
  selectionOutline.visible = true;
  return true;
}

/** 物体集合/几何资产变动后作废缓存（`afterObjectChange` 与资产写入处调） */
export function invalidateSelectionOutline() { lastKey = null; }

/** 纯测试用：把缓存与可见性复位 */
export function _resetSelectionOutline() {
  lastKey = null;
  selectionOutline.visible = false;
}
