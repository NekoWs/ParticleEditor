// 交互式新建图元的**线框预览**（§7.3）。
//
// Blender 的 Add Cube 工具在拖动期间只画**线**：底面是一个方框/圆，拉高时是长方体/柱体的
// 线框；真正的物体在确认那一刻才出现。这一层就是那几根线。
//
// 为什么需要它（用户报的）：拖动底面时看到的是**一个已经有高度的方盒**（图元默认 height = 1），
// 既没有「先定底面」的感觉，也不像 Blender 那样「只有几根线」。所以拖动期间：
//   ① 物体的点云**隐藏**（`obj.visible = false`，见 interaction.js 的 enterPrimitiveCreate）；
//   ② 只画这里的线框；确认/取消时把可见性还原。
// 几何生成在 `core/create-primitive.js` 的 `previewSegments()`（纯函数、可裸测），
// 这里只负责塞进 BufferGeometry 与配色。

import * as THREE from 'three';
import { paletteNum, onPaletteChange } from '../core/palette.js';
import { previewSegments } from '../core/create-primitive.js';
import { scene, setMatColor } from './scene.js';

/** 画在网格（20）之上、编辑模式覆盖层（30）之下 */
export const CREATE_PREVIEW_RENDER_ORDER = 25;

const mat = new THREE.LineBasicMaterial({ color: paletteNum('accent'), depthTest: false, transparent: true, opacity: 0.95 });
export const createPreview = new THREE.LineSegments(new THREE.BufferGeometry(), mat);
createPreview.frustumCulled = false;
createPreview.renderOrder = CREATE_PREVIEW_RENDER_ORDER;
createPreview.visible = false;
createPreview.name = 'create-preview';
scene.add(createPreview);

onPaletteChange(() => setMatColor(mat, paletteNum('accent')));

/** 画一段线框（`spec` 见 `previewSegments`）；尺寸为 0 时自动隐藏（还没开始拖） */
export function showCreatePreview(spec) {
  const arr = previewSegments(spec);
  if (!arr.length) { createPreview.visible = false; return; }
  createPreview.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
  createPreview.geometry.computeBoundingSphere();
  createPreview.visible = true;
}

export function hideCreatePreview() { createPreview.visible = false; }

/** 纯测试用：清掉几何与可见性 */
export function _resetCreatePreview() {
  createPreview.visible = false;
  createPreview.geometry = new THREE.BufferGeometry();
}
