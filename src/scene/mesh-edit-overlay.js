// 编辑模式的**网格覆盖层**：把 `obj.editMesh` 的顶点 / 边 / 面画在视口里，并标出选中的元素。
//
// ## 为什么需要它
//
// 用户的原话是「现在的编辑模式我只看到了能修改每一个点的位置之类的，根本没有『顶点』的概念」。
// 根因是视口里画的只有**采样出来的点云**（几百个点），而顶点是另一回事（一个立方体只有 8 个）。
// 这一层就是把「可编辑的拓扑」画出来：顶点是点、边是线、面是半透明片，选中的高亮——
// 与 Blender 进入编辑模式后看到的东西对应。
//
// ## 三个对象、一个重建键
//
// - 顶点（未选中 / 选中）→ 两个 `THREE.Points`（`sizeAttenuation:false`：屏幕像素恒定大小，
//   与导出无关，纯粹给人看）；
// - 边（未选中 / 选中）→ 两个 `THREE.LineSegments`；
// - 选中的面 → 一个半透明 `THREE.Mesh`（三角化后的选中面）。
//
// 重建键 = 物体 id + 网格修订号 + 层级变换 + 元素模式 + 选择版本。选择变化会换选择版本
// （`modes.js` 在 `pointsChanged` 时自增），所以点选一个顶点只重建这一层，不动求值与预览。
//
// 所有坐标都在**世界空间**（顶点表是物体局部的，这里按物体世界矩阵变换一次）：
// 这样不用把覆盖层挂进物体层级，也不必在物体没有对应 Three 对象时找地方挂。

import * as THREE from 'three';
import { state } from '../core/constants.js';
import { getObject } from '../core/objects.js';
import { editableMeshOfObject } from '../core/edit-mesh-ops.js';
import { meshEdges } from '../core/mesh.js';
import {
  getMode, isEditableMode, modeTarget, selectionVersionOf, getElementMode,
  isVertSelected, isEdgeSelected, isFaceSelected,
} from '../core/modes.js';
import { paletteNum, paletteHex, onPaletteChange } from '../core/palette.js';
import { scene, setMatColor } from './scene.js';
import { objectWorldMatrix, hierarchyTransformKey } from './object-matrix.js';
import { meshRevision } from '../core/mesh.js';

/** 覆盖层的渲染顺序：在物体预览（0/1）与世界轴（20）之上、gizmo（49+）之下 */
export const MESH_EDIT_RENDER_ORDER = 30;

export const meshEditGroup = new THREE.Group();
meshEditGroup.name = 'mesh-edit-overlay';
meshEditGroup.visible = false;
scene.add(meshEditGroup);

// 未选中 / 选中两组。选中色用主题里的橙色（与「选中物体描边」同一个语义色）。
// 顶点：**不吃深度**（始终画在粒子云之上）+ 更大更实——编辑模式里点云是半透明的，
// 让顶点参与深度测试时会被前方粒子挡住，用户的原话是「顶点根本不明显，这么多粒子挡住根本看不清」。
const vertMat = new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, color: paletteNum('text'), depthTest: false, transparent: true, opacity: 0.95 });
// 未选中的边：Blender 进编辑模式看到的是**被表面挡住**的细线框（背面的线不画），
// 所以这里开 depthTest 并压低不透明度——早先是 depthTest:false + 0.85，前后重叠看着很乱。
const edgeMat = new THREE.LineBasicMaterial({ color: paletteNum('muted'), depthTest: true, transparent: true, opacity: 0.5 });
const vertSelMat = new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, color: paletteNum('orange'), depthTest: false, vertexColors: true });
const edgeSelMat = new THREE.LineBasicMaterial({ color: paletteNum('orange'), depthTest: false, vertexColors: true });
// 选中的面：**比原来淡**（0.32 → 0.2）+ 顶点色渐变（中心亮、边缘柔），
// 用户原话是「选中面后把那个面也高亮，并且不要这么深」。
const faceSelMat = new THREE.MeshBasicMaterial({ color: paletteNum('orange'), transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide, vertexColors: true });

export const meshEditVerts = new THREE.Points(new THREE.BufferGeometry(), vertMat);
export const meshEditVertsSel = new THREE.Points(new THREE.BufferGeometry(), vertSelMat);
export const meshEditEdges = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMat);
export const meshEditEdgesSel = new THREE.LineSegments(new THREE.BufferGeometry(), edgeSelMat);
export const meshEditFacesSel = new THREE.Mesh(new THREE.BufferGeometry(), faceSelMat);
// 切割折线的预览线（画在网格表面上；depthTest 关掉，免得被网格自己挡住）
const knifeMat = new THREE.LineBasicMaterial({ color: paletteNum('orange'), depthTest: false });
export const meshEditKnife = new THREE.Line(new THREE.BufferGeometry(), knifeMat);

for (const o of [meshEditVerts, meshEditVertsSel, meshEditEdges, meshEditEdgesSel, meshEditFacesSel, meshEditKnife]) {
  o.frustumCulled = false;             // 顶点在世界坐标里，包围球每帧变，交给它算不如不算
  o.renderOrder = MESH_EDIT_RENDER_ORDER;
  meshEditGroup.add(o);
}
meshEditFacesSel.renderOrder = MESH_EDIT_RENDER_ORDER - 1;
meshEditKnife.renderOrder = MESH_EDIT_RENDER_ORDER + 1;   // 压在顶点/边之上，看得见切线

onPaletteChange(() => {
  setMatColor(vertMat, paletteNum('text'));
  setMatColor(vertSelMat, paletteNum('orange'));
  setMatColor(edgeMat, paletteNum('muted'));
  setMatColor(edgeSelMat, paletteNum('orange'));
  setMatColor(faceSelMat, paletteNum('orange'));
  setMatColor(knifeMat, paletteNum('orange'));
});

/**
 * 切割折线的预览：传世界空间的点列（几个点画几段），空数组 = 藏起来。
 * 这里**不做任何判定**，只负责画——取点与切割在 `interaction.js` / `core/mesh.js`，
 * 与「覆盖层只画、判定在 core」的既有分工一致。
 */
export function setKnifePreview(points) {
  const pts = points || [];
  if (pts.length < 1) { meshEditKnife.visible = false; return; }
  const arr = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    arr[i * 3] = pts[i][0]; arr[i * 3 + 1] = pts[i][1]; arr[i * 3 + 2] = pts[i][2];
  }
  // 只有一个点画不出线，但要让用户看到「第一个点已经落下了」→ 补一个极短线段
  const data = pts.length === 1 ? new Float32Array([...arr, ...arr]) : arr;
  meshEditKnife.geometry.setAttribute('position', new THREE.BufferAttribute(data, 3));
  meshEditKnife.geometry.computeBoundingSphere();
  meshEditKnife.visible = true;
}

/** 当前该被覆盖层表示的物体：编辑类模式 + 目标物体 + 它真有可编辑网格 */
export function meshEditTarget() {
  if (!isEditableMode()) return null;
  const obj = modeTarget();
  if (!obj) return null;
  if (!editableMeshOfObject(obj)) return null;    // 还没烘盘（点云/摄像机）→ 没有顶点可画
  return obj;
}

/** 世界坐标下的顶点表（供拾取复用；与覆盖层画出来的**完全相同**） */
export function meshEditWorldPositions(obj) {
  const m = editableMeshOfObject(obj);
  if (!m) return null;
  const matrix = objectWorldMatrix(obj);
  const n = m.positions.length / 3;
  const out = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.set(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]).applyMatrix4(matrix);
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
  }
  return out;
}

/** 世界坐标下的三角形表（面拾取与面高亮用；下标与网格的面表通过 `faceTris` 对应） */
export function meshEditWorldTriangles(obj) {
  const m = editableMeshOfObject(obj);
  if (!m) return null;
  const world = meshEditWorldPositions(obj);
  const tri = [];       // [顶点下标三元组]
  const faceOfTri = []; // 每个三角形属于哪个面
  m.faces.forEach((f, fi) => {
    for (let i = 1; i + 1 < f.length; i++) { tri.push(f[0], f[i], f[i + 1]); faceOfTri.push(fi); }
  });
  return { positions: world, indices: tri, faceOfTri, faceCount: m.faces.length };
}

function setColors(geo, arr) {
  const a = (arr instanceof Float32Array) ? arr : new Float32Array(arr || []);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

function setPositions(geo, arr) {
  geo.setAttribute('position', new THREE.BufferAttribute(arr instanceof Float32Array ? arr : new Float32Array(arr), 3));
}

let lastKey = null;


// —— 选中高亮的橙色渐变 ——
//
// 用户要求「选中后沿着选中的部分进行渐变橙色」。做法是以**选中元素的重心**为中心做径向渐变：
// 靠近重心 = 亮橙（palette 的 orange），往外 = 往主题前景色（text）混，越远越柔。
// 顶点/边/面共用同一套（同一组选中元素的重心），所以三种元素看起来是一个整体在发光。
// 颜色全部从调色板取（不写字面色值），主题切换后渐变也跟着换。
function mixColor(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function hexToRgb(hex) {
  const s = String(hex).replace('#', '');
  const v = s.length === 3 ? s.split('').map(c => c + c).join('') : s;
  return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
}
/** 选中元素的重心（世界），没有选中就返回 null */
function selectionCentroid(world, m, mode) {
  let sx = 0, sy = 0, sz = 0, cnt = 0;
  const add = (vi) => { sx += world[vi * 3]; sy += world[vi * 3 + 1]; sz += world[vi * 3 + 2]; cnt++; };
  if (mode === 'face') {
    for (let fi = 0; fi < m.faces.length; fi++) if (isFaceSelected(fi)) for (const v of m.faces[fi]) add(v);
  } else if (mode === 'edge') {
    for (const e of meshEdges(m)) if (isEdgeSelected(e.key)) { add(e.a); add(e.b); }
  } else {
    for (let i = 0; i < m.positions.length / 3; i++) if (isVertSelected(i)) add(i);
  }
  return cnt ? [sx / cnt, sy / cnt, sz / cnt] : null;
}
/** 渐变色：t=1（在重心上）→ 纯橙；t=0（最远）→ 橙混主题前景色（柔） */
function gradientRgb(t) {
  const hot = hexToRgb(paletteHex('orange'));
  const soft = hexToRgb(paletteHex('text'));
  const k = Math.max(0, Math.min(1, t));
  return mixColor(soft, hot, 0.35 + 0.65 * k);
}

/** 纯测试用：把缓存与可见性复位 */
export function _resetMeshEditOverlay() { lastKey = null; meshEditGroup.visible = false; setKnifePreview([]); }

/**
 * 每帧调用：键没变就只做一次字符串比较（与选中描边同一套做法）。
 * @param {boolean} [force]
 */
export function updateMeshEditOverlay(force = false) {
  const obj = meshEditTarget();
  if (!obj) {
    meshEditGroup.visible = false;
    lastKey = null;
    return false;
  }
  const key = [obj.id, meshRevision(obj.editMesh), hierarchyTransformKey(obj), getElementMode(), selectionVersionOf()].join('§');
  if (!force && key === lastKey) { meshEditGroup.visible = true; return false; }
  lastKey = key;

  const m = editableMeshOfObject(obj);
  const world = meshEditWorldPositions(obj);
  const mode = getElementMode();
  // 选中部分的（世界）重心：橙色渐变以它为中心（见上面的 gradientRgb 注释）
  const centroid = selectionCentroid(world, m, mode);
  const maxDist = (() => {
    if (!centroid) return 1;
    let mx = 1e-6;
    for (let i = 0; i < world.length; i += 3) {
      const d = Math.hypot(world[i] - centroid[0], world[i + 1] - centroid[1], world[i + 2] - centroid[2]);
      if (d > mx) mx = d;
    }
    return mx;
  })();
  /** 一组世界坐标点 → 每个点一个渐变色的扁平数组（与位置一一对应） */
  const selColors = (arr, _c, bias = 0) => {
    const out = new Float32Array((arr.length / 3) * 3);
    for (let i = 0; i < arr.length; i += 3) {
      const d = centroid
        ? Math.hypot(arr[i] - centroid[0], arr[i + 1] - centroid[1], arr[i + 2] - centroid[2])
        : 0;
      const t = (1 - d / maxDist) + bias;
      const c = gradientRgb(t);
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2];
    }
    return out;
  };

  // 顶点
  const n = m.positions.length / 3;
  const unsel = [], sel = [];
  for (let i = 0; i < n; i++) {
    const dst = (mode !== 'face' && isVertSelected(i)) ? sel : unsel;
    dst.push(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]);
  }
  setPositions(meshEditVerts.geometry, unsel);
  setPositions(meshEditVertsSel.geometry, sel);
  setColors(meshEditVertsSel.geometry, selColors(sel, centroid));
  vertSelMat.size = 9;

  // 边
  const eUn = [], eSel = [];
  for (const e of meshEdges(m)) {
    const dst = isEdgeSelected(e.key) ? eSel : eUn;
    dst.push(
      world[e.a * 3], world[e.a * 3 + 1], world[e.a * 3 + 2],
      world[e.b * 3], world[e.b * 3 + 1], world[e.b * 3 + 2],
    );
  }
  setPositions(meshEditEdges.geometry, eUn);
  setPositions(meshEditEdgesSel.geometry, eSel);
  setColors(meshEditEdgesSel.geometry, selColors(eSel, centroid));

  // 选中的面
  const fpos = [];
  m.faces.forEach((f, fi) => {
    if (!isFaceSelected(fi)) return;
    for (let i = 1; i + 1 < f.length; i++) {
      for (const vi of [f[0], f[i], f[i + 1]]) {
        fpos.push(world[vi * 3], world[vi * 3 + 1], world[vi * 3 + 2]);
      }
    }
  });
  setPositions(meshEditFacesSel.geometry, fpos);
  setColors(meshEditFacesSel.geometry, selColors(fpos, centroid, 0.55));
  meshEditFacesSel.visible = fpos.length > 0;

  // 顶点/边在「面模式」下仍然画出来（用户要看得见拓扑），只是不参与选择高亮
  meshEditVerts.visible = mode !== 'face';
  meshEditVertsSel.visible = mode !== 'face';
  meshEditEdges.visible = mode !== 'face';
  meshEditEdgesSel.visible = mode !== 'face';

  meshEditGroup.visible = true;
  return true;
}

/** 当前编辑目标在视口里该被点到的元素数（走查/调试用） */
export function meshEditCounts() {
  const obj = meshEditTarget();
  if (!obj) return null;
  const m = editableMeshOfObject(obj);
  return { vertices: m.positions.length / 3, faces: m.faces.length, edges: meshEdges(m).length, mode: getElementMode(), state: getMode() };
}

void state;
