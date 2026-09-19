// Three.js 场景：建渲染器、相机、轨道控制、粒子材质、gizmo 与摄像机可视化这些共用对象。
// three/tsl 的节点是 Proxy 构造的：mul/toVarying/addAssign/分量访问对 WebStorm 类型不可见，
// 会整片报 unresolved（三.js 官方源码同样用 noinspection 压这类误报），这里文件级压掉这三类。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures


import * as THREE from 'three/webgpu';
import {
  attribute, uniform, texture, textureLoad, Fn, If, select, mix, clamp, floor, mod, min, max, smoothstep,
  vec2, vec3, vec4, cross, dot, positionGeometry, modelViewMatrix, modelViewProjection,
  instanceIndex, ivec2, int, float,
} from 'three/tsl';
import { OrbitControls, state } from '../state/constants.js';
import { paletteNum, onPaletteChange } from '../ui/palette.js';
import {
  RING_RADIUS, RING_TUBE, VIEW_RING_RADIUS, VIEW_RING_TUBE,
  ARROW_SHAFT_LEN, ARROW_SHAFT_R, ARROW_HEAD_H, ARROW_HEAD_R, ARROW_HEAD_AT_MOVE,
  FACE_SIZE, FACE_AT, SCALE_CUBE_SIZE, SCALE_CUBE_AT, SCALE_PLANE_SIZE, SCALE_PLANE_AT,
} from './gizmo-layout.js';

// 三轴各自的含义色：色值只在 ui/palette.js 定义，这里只把轴映射到颜色名。
const AXIS_COLOR_KEY = { X: 'axisX', Y: 'axisY', Z: 'axisZ' };
function axisColorNum(axis) { return paletteNum(AXIS_COLOR_KEY[axis]); }

export const viewport = document.getElementById('viewport');
// WebGPURenderer：WebGPU 不可用时自动退回 WebGL2 后端（three 内置 webgl-fallback），
// 两条路径共用同一份 TSL 材质，不需要两套渲染器代码。
export const renderer = new THREE.WebGPURenderer({ antialias: false, alpha: true });
// WebGPURenderer 首次 render 前必须 init()（后端异步建设备/上下文）；main.js 启动时 await。
let rendererInitPromise = null;
export function initRenderer() {
  if (!rendererInitPromise) {
    rendererInitPromise = renderer.init().catch((e) => { rendererInitPromise = null; throw e; });
  }
  return rendererInitPromise;
}
renderer.setClearColor(paletteNum('stageClear'), 1);
viewport.appendChild(renderer.domElement);
// 触屏上必须禁止浏览器原生手势，否则 OrbitControls 与编辑器手势会同时被滚动/缩放打断。
renderer.domElement.style.touchAction = 'none';

// 根据视口 CSS 尺寸与设备像素比，随时限制实际渲染分辨率：设一个像素上限，
// 超出就自动降低渲染倍率（最低 0.75），避免 4K 大屏按 devicePixelRatio=2 渲染到 7680×4320 时帧率骤降。
const MAX_RENDER_PIXELS = 2560 * 1440; // 约 370 万像素，优先帧率
const MIN_RENDER_SCALE = 0.75;
export function updateRenderScale() {
  const cssW = viewport.clientWidth || 1;
  const cssH = viewport.clientHeight || 1;
  const dpr = window.devicePixelRatio || 1;
  let ratio = Math.min(dpr, 2);
  if (cssW * cssH * ratio * ratio > MAX_RENDER_PIXELS) {
    ratio = Math.sqrt(MAX_RENDER_PIXELS / (cssW * cssH));
  }
  ratio = Math.max(MIN_RENDER_SCALE, ratio);
  renderer.setPixelRatio(ratio);
}

export const scene = new THREE.Scene();

// —— 场景上色点标记：彩色小球标出「按位置上色」的点 ——
const cpMarkerGroup = new THREE.Group();
cpMarkerGroup.name = 'effectColorPointMarkers';
scene.add(cpMarkerGroup);

/**
 * 同步上色点标记（数量对齐、位置/颜色直接更新；点的 pos 是效果自己坐标，center 平移到世界）。
 * @param {object[]} points { pos:[x,y,z], color:'#rrggbb' }[]
 * @param {number[]} center 效果中心
 */
export function setColorPointMarkers(points, center = [0, 0, 0]) {
  const list = Array.isArray(points) ? points : [];
  while (cpMarkerGroup.children.length > list.length) {
    const m = cpMarkerGroup.children.pop();
    if (m instanceof THREE.Mesh) {
      m.geometry.dispose();
      m.material.dispose();
    }
  }
  list.forEach((cp, i) => {
    let m = cpMarkerGroup.children[i];
    if (!m) {
      m = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }),
      );
      m.renderOrder = 999;
      cpMarkerGroup.add(m);
    }
    const p = Array.isArray(cp.pos) ? cp.pos : [0, 0, 0];
    m.position.set(p[0] + (center[0] || 0), p[1] + (center[1] || 0), p[2] + (center[2] || 0));
    if (m instanceof THREE.Mesh) {
      m.material.color.set(cp.color || '#ffffff');
      // 框选选中的上色点放大一圈（拾取条目与标记同序，上一帧的条目可用）
      const e = cpPickEntries[i];
      const key = e ? e.effectId + ':' + e.layerIndex + ':' + e.cpIndex : null;
      m.scale.setScalar(key && cpSelectedKeys.has(key) ? 1.7 : 1);
    }
  });
}

// —— 效果线视口拾取数据（interaction 用）：效果预览粒子与上色点的「点选用」副本 ——
let effectPickPositions = new Float32Array(0);
let effectPickIds = [];
let cpPickEntries = [];
let cpSelectedKeys = new Set();

export function setEffectPickPoints(positions, ids) {
  effectPickPositions = positions || new Float32Array(0);
  effectPickIds = ids || [];
}
export function effectPickData() {
  return { positions: effectPickPositions, ids: effectPickIds };
}
export function setColorPointPickEntries(entries) {
  cpPickEntries = entries || [];
}
export function colorPointPickEntries() {
  return cpPickEntries;
}
/** 框选选中的上色点 key 集（effectId:layerIndex:cpIndex）——标记按它放大高亮 */
export function setColorPointSelectedKeys(keys) {
  cpSelectedKeys = keys instanceof Set ? keys : new Set(keys || []);
}
export const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
camera.position.set(12, 8, 14);

export const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.update();
controls.mouseButtons = { LEFT: null, MIDDLE: null, RIGHT: null };

export const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(), 0, Infinity);
export const pointer = new THREE.Vector2();

// 写材质颜色（LineBasicMaterial / MeshBasicMaterial 等各类基础材质共用入口）。
// 用 Color.set：数字 hex 和 THREE.Color 对象都能接（setHex 遇 Color 对象会 Math.floor 成 NaN 变黑）。
export function setMatColor(material, color) {
  // noinspection JSUnresolvedVariable
  material.color.set(color);
}

// 把 RGBA 颜色写入实例颜色缓冲的第 i 个粒子（欢迎页/预设预览与主渲染共用）。
export function fillColor4(out, i, c) {
  out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = c[3];
}

// 预览点集里写一个粒子：位置 + 偏移、颜色、固定广告牌尺寸（欢迎页/预设窗口预览共用）。
export function writePreviewPoint(positions, colors, sizes, i, p, ox, oy, oz, SZF) {
  positions[i * 3] = p.pos[0] + ox;
  positions[i * 3 + 1] = p.pos[1] + oy;
  positions[i * 3 + 2] = p.pos[2] + oz;
  fillColor4(colors, i, p.color);
  let sx = p.scale[0] * SZF, sy = p.scale[1] * SZF;
  if (sx < 0.02) sx = 0.02;
  if (sy < 0.02) sy = 0.02;
  sizes[i * 3] = sx; sizes[i * 3 + 1] = sy; sizes[i * 3 + 2] = 1; // 预览始终广告牌
}

// 底部平面网格：距离无限（视觉上延伸至地平线），移除与世界轴重合的 x=0 / z=0 中心线
export const grid = (function makeGrid() {
  const half = 500, step = 1;
  const pts = [];
  for (let i = -500; i <= 500; i++) {
    const v = i * step;
    if (Math.abs(v) < 1e-6) continue; // 跳过中心线（x=0 与 z=0，由世界轴线来画）
    pts.push(-half, 0, v, half, 0, v); // 沿 X 的线（z=v）
    pts.push(v, 0, -half, v, 0, half); // 沿 Z 的线（x=v）
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: paletteNum('gridColor'), transparent: true, opacity: 0.9 }));
})();
grid.position.y = 0;
scene.add(grid);

// 主题切换时更新场景底色、地面网格与轴线配色：材质颜色是创建时定的，这里统一重新读调色板。
export function applySceneTheme() {
  renderer.setClearColor(paletteNum('stageClear'), 1);
  setMatColor(grid.material, paletteNum('gridColor'));
  for (const key of Object.keys(WORLD_AXIS_DEFS)) {
    const w = worldAxes[key];
    if (!w) continue;
    setMatColor(w.mesh.material, axisColorNum(key));
    w.baseColor.setHex(axisColorNum(key)); // setWorldAxisGlow 变亮时的参照色
  }
  CAM_WIDGET_COLOR = paletteNum('camWidget');
  CAM_WIDGET_ACTIVE_COLOR = paletteNum('camWidgetActive');
  for (const w of Object.values(cameraWidgetMap)) setMatColor(w.mat, CAM_WIDGET_COLOR);
  // 面移动器的描边只在创建时写一次，这里同步
  for (const f of Object.values(gizmoFaces)) if (f.userData.edgeMat) setMatColor(f.userData.edgeMat, paletteNum('onAccent'));
  // 缩放手柄：轴方块用各自的轴色（和旋转环/箭头同一来源），面手柄描边同面移动器
  for (const [axis, h] of Object.entries(gizmoScaleHandles)) setMatColor(h.cube.material, axisColorNum(axis));
  for (const f of Object.values(gizmoScalePlanes)) {
    setMatColor(f.material, GIZMO_SCALE_PLANE_DEFS[f.userData.face].color);
    if (f.userData.edgeMat) setMatColor(f.userData.edgeMat, paletteNum('onAccent'));
  }
}
// 主题事件直接刷新一次，免得别处忘了调 applySceneTheme。
onPaletteChange(applySceneTheme);

// —— 底部世界三轴指示器（无限长，双向） ——
// 默认只显示 X/Z（与底部网格同面）；操作 Y 轴（移动/旋转拖拽）时才显示 Y。
// 平时 depthTest:true 正常被遮挡（不穿透）；操作中由 setWorldAxisGlow 改为穿透显示。
export const WORLD_AXIS_LEN = 3000; // 半长：轴向从 -3000 延伸到 +3000
export const WORLD_AXIS_DEFS = {
  X: { dir: new THREE.Vector3(1, 0, 0) },
  Y: { dir: new THREE.Vector3(0, 1, 0) },
  Z: { dir: new THREE.Vector3(0, 0, 1) },
};
export const worldAxes = {};
(function buildWorldAxes() {
  const up = new THREE.Vector3(0, 1, 0);
  for (const [key, def] of Object.entries(WORLD_AXIS_DEFS)) {
    // 无体积的线（THREE.Line，1px，与网格同细）：相机经过时不会看到体积
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -WORLD_AXIS_LEN, 0),
      new THREE.Vector3(0, WORLD_AXIS_LEN, 0),
    ]);
    // 默认 depthTest:true：不穿透，被物体正常遮挡；操作中才由 setWorldAxisGlow 改为穿透
    const mat = new THREE.LineBasicMaterial({ color: axisColorNum(key), transparent: true, opacity: 1.0, depthTest: true, depthWrite: false });
    const line = new THREE.Line(geo, mat);
    line.quaternion.setFromUnitVectors(up, def.dir);
    // 两端延伸：中心在原点（-LEN ~ +LEN），与地面网格同面（网格中心线已移除，不会重合）
    line.position.set(0, 0, 0);
    line.renderOrder = 20;
    line.visible = key !== 'Y';
    line.scale.set(1, 1, 1);
    worldAxes[key] = { mesh: line, baseColor: new THREE.Color(axisColorNum(key)) };
    scene.add(line);
  }
})();

export function setWorldAxisVisible(key, visible) { if (worldAxes[key]) worldAxes[key].mesh.visible = visible; }
// glow: 0~1，把轴色向白色混合（变亮），并略微提高透明度/置顶，使其透过遮挡显示
export function setWorldAxisGlow(key, glow) {
  const w = worldAxes[key];
  if (!w) return;
  w.mesh.material.color.copy(w.baseColor).lerp(new THREE.Color(1, 1, 1), Math.max(0, Math.min(1, glow)));
  w.mesh.material.opacity = 0.85 + glow * 0.15;
  const active = glow > 0.01;
  // 操作中（active）：变亮 + 穿透遮挡显示；平时：正常深度测试（线无体积，粗细不变）
  w.mesh.material.depthTest = !active;
  w.mesh.renderOrder = active ? 21 : 20;
}
// 恢复默认状态：X/Z 常显、Y 隐藏、无高亮
export function resetWorldAxisState() {
  for (const key of Object.keys(WORLD_AXIS_DEFS)) {
    setWorldAxisVisible(key, key !== 'Y');
    setWorldAxisGlow(key, 0);
  }
}

function makeCanvasTexture(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  // noinspection JSValidateTypes
  tex.minFilter = THREE.NearestFilter;
  // noinspection JSValidateTypes
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

// 方形贴图（2D 广告牌，始终朝向相机）
export function makeSquareTexture() {
  // 纯白在片元里和粒子色 vColor 相乘，等于不改色，不能换成主题色。
  return makeCanvasTexture(16, (ctx, s) => { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, s, s); });
}

// 选中描边用方框贴图（中心透明，露出粒子本色，形状与粒子一致）
export function makeRingTexture() {
  // 只用描边的 alpha 做遮罩（描边颜色由片元着色器给出），RGB 必须为纯白。
  return makeCanvasTexture(32, (ctx, s) => { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, s - 2, s - 2); });
}

export function focalLengthPx() {
  const h = renderer.domElement.clientHeight || 1;
  return h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}

// 所有粒子共用的小四边形（4 顶点，uv 0..1）：定义移进 particle-quad.js（GPU 预览等模块复用，
// 它们不能拉 scene.js 这条 DOM 依赖链）。
export { makeParticleQuadGeometry } from './particle-quad.js';
// 再导出不会给本模块建绑定：scene.js 自己建四个 InstancedMesh 还要用它，必须另行 import
import { makeParticleQuadGeometry } from './particle-quad.js';

// —— 粒子着色公共节点（TSL）：主/选中/预览四份材质共用同一套定义 ——
// 图集纹理与全局时间是可替换的共享节点：rebuildAtlas 换 value，main.js 每帧 setShaderTime。
const atlasTexNode = texture(makeSquareTexture());
const shaderTimeNode = uniform(0);
export function setShaderTime(t) { shaderTimeNode.value = t; }

// 预览近景淡出范围（vec2 uniform，两份预览材质共用；主材质用常量 [0,0] 关闭该分支）
const previewCamFadeNode = uniform(new THREE.Vector2(0, 0));
export function setPreviewCamFade(range) {
  previewCamFadeNode.value = new THREE.Vector2(Number(range && range[0]) || 0, Number(range && range[1]) || 0);
}

// 实例属性按名字取（几何体上的 InstancedBufferAttribute）。UV 数据不走 attribute——
// 每个 attribute 占一个顶点缓冲槽位（WebGPU 上限 8），UV 打成数据纹理由片元 textureLoad 采样，
// 主材质顶点缓冲只有 5 个（position/aPosition/aColor/aSize/aQuat）。
const aPosition = attribute('aPosition');
const aColor = attribute('aColor');
const aSize = attribute('aSize');
const aQuat = attribute('aQuat');

// UV 数据纹理节点：render.js 每次重建缓冲时换 value（主粒子 / 选中粒子各一份）
const uvDummy = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
uvDummy.needsUpdate = true;
export const pointsUVTexNode = texture(uvDummy);
export const selectedUVTexNode = texture(uvDummy);

// 逐粒子四元数旋转（q·v·q⁻¹ 的化简形式；广告牌平面与自转轴共用）
const quatRotate = Fn(([q, v]) => {
  const t = cross(q.xyz, v).mul(2.0);
  return v.add(q.w.mul(t)).add(cross(q.xyz, t));
});

// 顶点阶段产出的 varying：同一个节点对象在片元阶段自动变成读取
const vColor = aColor.toVarying('vColor');
// UV 相关 varying 按材质在 makeParticleShaders 里按需创建：预览材质不读 UV 属性，
// 不创建就没有对应顶点缓冲槽位（WebGPU 顶点缓冲上限 8，全属性绑定会超限）。

/**
 * 一套粒子着色器（顶点 + 片元）。
 * @param {{quatBillboard:boolean, sizeMul:number, camFadeNode:(object|null), withUV:boolean, uvTexNode:(object|null)}} opts
 */
function makeParticleShaders({ quatBillboard, sizeMul = 1, camFadeNode = null, withUV = false, uvTexNode = null }) {
  let vCamDist = null;
  // UV 打包纹理：每粒子 4 个纹素（[uv, uvScale, uvAnim, uvTex.xy+uvMode+pad]），宽 1024（见 render.js）
  const uvPack = (row) => {
    const t = instanceIndex.mul(4).add(row);
    const x = int(float(t).mod(1024.0));
    const y = int(floor(float(t).div(1024.0)));
    return textureLoad(uvTexNode, ivec2(x, y));
  };
  const uvNodes = withUV
    ? { vUv: null, uv: () => uvPack(0), scale: () => uvPack(1), anim: () => uvPack(2), tex: () => uvPack(3) }
    : null;
  const vertexNode = Fn(() => {
    if (uvNodes) {
      // 四边形 uv == 位置 + 0.5：省掉 geometry uv attribute 这个顶点缓冲槽位
      uvNodes.vUv = positionGeometry.xy.add(0.5).toVarying('vUv');
    }
    // 相机右/上方向（模型恒为单位阵，modelViewMatrix 即 view 矩阵）
    const camRight = vec3(modelViewMatrix[0][0], modelViewMatrix[1][0], modelViewMatrix[2][0]);
    const camUp = vec3(modelViewMatrix[0][1], modelViewMatrix[1][1], modelViewMatrix[2][1]);
    const billRight = quatBillboard ? quatRotate(aQuat, camRight) : camRight;
    const billUp = quatBillboard ? quatRotate(aQuat, camUp) : camUp;
    const localRight = quatRotate(aQuat, vec3(1.0, 0.0, 0.0));
    const localUp = quatRotate(aQuat, vec3(0.0, 1.0, 0.0));
    const offset = select(
      aSize.z.greaterThan(0.5),
      billRight.mul(positionGeometry.x.mul(aSize.x).mul(sizeMul)).add(billUp.mul(positionGeometry.y.mul(aSize.y).mul(sizeMul))),
      localRight.mul(positionGeometry.x.mul(aSize.x).mul(sizeMul)).add(localUp.mul(positionGeometry.y.mul(aSize.y).mul(sizeMul))),
    );
    const worldPos = vec4(aPosition.add(offset), 1.0);
    // 近景淡出用的相机距离（view 空间 z 的负值 = 相机正前方多远）
    vCamDist = modelViewMatrix.mul(worldPos).z.negate().toVarying('vCamDist');
    return modelViewProjection.mul(worldPos);
  })();
  const fadeNode = camFadeNode || vec2(0.0, 0.0);
  const makeFragment = (uvn) => Fn(() => {
    // 四边形 uv 就是粒子内坐标（0..1），无需再裁剪非正方形点精灵
    const baseColor = vec4(vColor.rgb, vColor.a);
    let colored = baseColor;
    if (uvn) {
      const start = vec2(uvn.scale().x, uvn.scale().y).toVar();
      If(uvn.tex().z.greaterThan(2.5), () => {
        const maxF = max(1.0, uvn.anim().w);
        const rawFrame = floor(shaderTimeNode.mul(uvn.anim().z));
        const frame = select(uvn.tex().z.greaterThan(3.5), min(rawFrame, maxF.sub(1.0)), mod(rawFrame, maxF));
        const cols = select(
          uvn.anim().x.greaterThan(0.0).and(uvn.scale().x.lessThan(uvn.tex().x)),
          floor(uvn.tex().x.sub(1.0).sub(uvn.scale().x).div(uvn.anim().x)).add(1.0),
          1.0,
        );
        start.x.addAssign(uvn.anim().x.mul(mod(frame, cols)));
        start.y.addAssign(uvn.anim().y.mul(floor(frame.div(cols))));
      });
      const sp = start.div(uvn.tex().xy);
      const ep = sp.add(uvn.scale().zw.div(uvn.tex().xy));
      const coef = clamp(mix(sp, ep, uvn.vUv), 0.0, 1.0);
      const atlasCoord = mix(uvn.uv().xy, uvn.uv().zw, coef);
      const tex = texture(atlasTexNode, atlasCoord);
      colored = select(uvn.tex().z.lessThan(0.5), baseColor, baseColor.mul(tex));
    }
    // 近景淡出（近似）：x < y 才生效；[0,0] 关闭。不能用 [0,1e9]：smoothstep 数值上 ≈0，所有粒子 alpha 会被压没。
    // hi 钳到 low+ε：fade 尚未设置（[0,0]）时 smoothstep 参数不能相等，否则 WGSL 编译直接失败。
    const hi = max(fadeNode.y, fadeNode.x.add(0.0001));
    const faded = select(
      fadeNode.y.greaterThan(fadeNode.x),
      colored.a.mul(smoothstep(fadeNode.x, hi, vCamDist)),
      colored.a,
    );
    // 全透明像素 discard：不写深度，否则 transparent+depthWrite 会让贴图透明区遮挡后面的粒子
    faded.lessThan(0.003).discard();
    return vec4(colored.rgb, faded);
  })();
  const fragmentNode = makeFragment(uvNodes);
  return { vertexNode, fragmentNode, uvNodes };
}

/**
 * 建一份粒子 NodeMaterial。
 * @param {{quatBillboard:boolean, sizeMul:number, camFadeNode:(object|null), withUV:boolean, depthWrite:boolean, blending:number}} opts
 */
function makeParticleMaterial({ quatBillboard, sizeMul = 1, camFadeNode = null, withUV = false, uvTexNode = null, depthWrite, blending }) {
  const m = new THREE.NodeMaterial();
  m.transparent = true;
  m.depthWrite = depthWrite;
  m.blending = blending;
  const s = makeParticleShaders({ quatBillboard, sizeMul, camFadeNode, withUV, uvTexNode });
  m.vertexNode = s.vertexNode;
  m.fragmentNode = s.fragmentNode;
  return m;
}

export const pointsMaterial = makeParticleMaterial({
  quatBillboard: true,
  withUV: true,
  uvTexNode: pointsUVTexNode,
  depthWrite: true,
  blending: THREE.NormalBlending,
});

// —— 贴图图集（atlas）：把所有贴图拼成一张大图，粒子用 per-point UV 采样 ——
export let texAtlasMap = {};
export let texAtlasTexture = null;

export function rebuildAtlas() {
  const names = Object.keys(state.textures || {});
  if (names.length === 0) {
    texAtlasMap = {};
    return;
  }
  const cols = Math.ceil(Math.sqrt(names.length));
  let maxW = 0, maxH = 0;
  for (const n of names) { const t = state.textures[n]; maxW = Math.max(maxW, t.width); maxH = Math.max(maxH, t.height); }
  // 四周各留 1 像素透明边：让所有贴图内容严格落在 (0,1) 内部，避免 NearestFilter 在 v=0 / v=1 精确边界采样时取到错误行（「1」格误采到底部）。
  const gutter = 1;
  const cellW = maxW + gutter, cellH = maxH + gutter;
  const rows = Math.ceil(names.length / cols);
  const atlasW = Math.max(2, cols * cellW + gutter);
  const atlasH = Math.max(2, rows * cellH + gutter);

  // DataTexture：直接写 RGBA 像素数组，方向全由我们定，不经 CanvasTexture 上传时悄悄翻转。
  // 约定：data 行 0 = 贴图顶（与游戏端 MC 纹理 v=0=图顶 完全一致）；flipY=false。
  const data = new Uint8Array(atlasW * atlasH * 4); // 全 0 = 透明
  const map = {};
  names.forEach((name, i) => {
    const t = state.textures[name];
    const cx = gutter + (i % cols) * cellW;
    const cy = gutter + Math.floor(i / cols) * cellH;
    for (let y = 0; y < t.height; y++) {
      for (let x = 0; x < t.width; x++) {
        const s = (y * t.width + x) * 4;
        const d = ((cy + y) * atlasW + (cx + x)) * 4;
        data[d] = t.data[s];
        data[d + 1] = t.data[s + 1];
        data[d + 2] = t.data[s + 2];
        data[d + 3] = t.data[s + 3];
      }
    }
    // v0 = 区域顶、v1 = 区域底（自顶向下，v=0=顶）
    map[name] = {
      u0: cx / atlasW, v0: cy / atlasH,
      u1: (cx + t.width) / atlasW, v1: (cy + t.height) / atlasH,
      w: t.width, h: t.height,
    };
  });
  texAtlasMap = map;

  if (texAtlasTexture) { texAtlasTexture.dispose(); texAtlasTexture = null; }
  texAtlasTexture = new THREE.DataTexture(data, atlasW, atlasH, THREE.RGBAFormat);
  texAtlasTexture.flipY = false;      // v=0 = 数组行 0 = 贴图顶
  // noinspection JSValidateTypes
  texAtlasTexture.minFilter = THREE.NearestFilter;
  // noinspection JSValidateTypes
  texAtlasTexture.magFilter = THREE.NearestFilter;
  texAtlasTexture.generateMipmaps = false;   // 无 mipmap，避免 NPOT 边界出怪纹
  // noinspection JSValidateTypes
  texAtlasTexture.wrapS = THREE.ClampToEdgeWrapping;
  // noinspection JSValidateTypes
  texAtlasTexture.wrapT = THREE.ClampToEdgeWrapping;
  texAtlasTexture.needsUpdate = true;
  // 共享图集节点换 value：主/选中/预览四份材质自动指向新图集（不再逐份同步 uniforms）
  atlasTexNode.value = texAtlasTexture;
}

// 选中描边（方形边框，中心透明露出粒子本色）。描边色按粒子实际显示颜色（实例色 × 贴图）的 Rec.709 亮度反过来：亮粒子配黑边、暗粒子配白边，保证描边与粒子边缘始终有足够对比度。
const ringTexNode = texture(makeRingTexture());
// UV 打包缓冲按需创建（首帧着色器构建可能在 render.js 写缓冲之前）
const selectedShaders = makeParticleShaders({
  quatBillboard: false,
  sizeMul: 1.1,
  withUV: true,
  uvTexNode: selectedUVTexNode,
});
const selUV = selectedShaders.uvNodes;
const selectedFragmentNode = Fn(() => {
  const tex = texture(ringTexNode, selUV.vUv).toVar();
  // 与主渲染一样的贴图采样：得到粒子在该像素实际显示的颜色
  const shown = vec3(0.0).toVar();
  shown.assign(vColor.rgb);
  If(selUV.tex().z.greaterThanEqual(0.5), () => {
    const sp = selUV.scale().xy.div(selUV.tex().xy);
    const ep = sp.add(selUV.scale().zw.div(selUV.tex().xy));
    const coef = clamp(mix(sp, ep, selUV.vUv), 0.0, 1.0);
    shown.assign(vColor.rgb.mul(texture(atlasTexNode, mix(selUV.uv().xy, selUV.uv().zw, coef)).rgb));
  });
  const lum = dot(shown, vec3(0.299, 0.587, 0.114));
  const edge = select(lum.greaterThan(0.5), vec3(0.0), vec3(1.0));
  tex.a.lessThan(0.003).discard();
  return vec4(edge, tex.a);
})();

export const selectedMaterial = new THREE.NodeMaterial();
selectedMaterial.transparent = true;
selectedMaterial.depthWrite = false;
selectedMaterial.blending = THREE.NormalBlending;
selectedMaterial.vertexNode = selectedShaders.vertexNode;
selectedMaterial.fragmentNode = selectedFragmentNode;

export let points = new THREE.InstancedMesh(makeParticleQuadGeometry(), pointsMaterial, 1);
export let selectedPoints = new THREE.InstancedMesh(makeParticleQuadGeometry(), selectedMaterial, 1);

// 预览专用材质（普通 / 加法）：共享 uCamFade 节点（近景淡出近似只在预览上开，不影响旧粒子），
// 图集与时间已是全局共享节点，不再逐份同步。必须在预览网格之前定义（网格初始就用它）。
function makePreviewMaterial(blending) {
  return makeParticleMaterial({ quatBillboard: true, camFadeNode: previewCamFadeNode, withUV: false, depthWrite: false, blending });
}
export const previewNormalMaterial = makePreviewMaterial(THREE.NormalBlending);
export const previewAdditiveMaterial = makePreviewMaterial(THREE.AdditiveBlending);
// 预览网格初始就用预览材质（无 UV 属性绑定，不占顶点缓冲槽位）
export let previewPoints = new THREE.InstancedMesh(makeParticleQuadGeometry(), previewNormalMaterial, 1);
export let previewAdditivePoints = new THREE.InstancedMesh(makeParticleQuadGeometry(), previewAdditiveMaterial, 1);
points.frustumCulled = false;       // 每个粒子的位置在自定义 attribute 里，包围球无法反映粒子分布
selectedPoints.frustumCulled = false;
previewPoints.frustumCulled = false;
previewAdditivePoints.frustumCulled = false;
points.renderOrder = 0;
selectedPoints.renderOrder = 1;
previewPoints.renderOrder = 0;
previewAdditivePoints.renderOrder = 0;
scene.add(points);
scene.add(selectedPoints);
scene.add(previewPoints);
scene.add(previewAdditivePoints);

// 隐藏的点集只用于射线拾取（Raycaster 的 Points 阈值逻辑）。render.js 会把它的 position attribute 指向 points 的同一份实例位置缓冲，让拾取与渲染用同一份数据。
export const pointsPick = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
pointsPick.frustumCulled = false;

export const gizmoGroup = new THREE.Group();
scene.add(gizmoGroup);
gizmoGroup.visible = false;

// 旋转控制器子组：跟随物体自己的坐标轴（对象 rot 轨道），移动控制器保持世界朝向
export const gizmoRotateGroup = new THREE.Group();
gizmoGroup.add(gizmoRotateGroup);

// gizmo 渲染顺序最高：无视遮挡关系，始终绘制在最上层
export const GIZMO_RING_RENDER_ORDER = 50;
export const GIZMO_FACE_RENDER_ORDER = 51;
export const GIZMO_ARROW_RENDER_ORDER = 52;

// —— 旋转控制器（Blender 风格，世界朝向） ——
// 三个轴的圆环用分段弧拼成，只显示「从相机能看到」的一半（渲染上像放了个球体，环是球面的可见部分）；外面的视图环绕视线方向旋转。
// 环/箭头/面移动器与轴含义色同一来源：用 getter 实时取色，主题切换后不留旧色。
// **所有尺寸取自 ./gizmo-layout.js**：点击判定用的是同一份数字，改这里就够了。
export const AXIS_RING_COLORS = {
  get X() { return axisColorNum('X'); },
  get Y() { return axisColorNum('Y'); },
  get Z() { return axisColorNum('Z'); },
};
// 各轴环的环面法线 = 旋转轴方向（世界朝向）
export const RING_NORMALS = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
export const RING_SEGMENTS = 72;                       // 每环分段数（分段越多弧线越圆）
export const RING_SEG_ARC = (Math.PI * 2) / RING_SEGMENTS;
export const gizmoRingSegs = {};                        // { X: [mesh...], Y: [...], Z: [...] }
export const gizmoRingSegDirs = {};                     // 各段中点方向（自己的坐标，gizmo 没旋转时就是世界方向）
(function buildRotateRings() {
  const zAxis = new THREE.Vector3(0, 0, 1);
  for (const axis of ['X', 'Y', 'Z']) {
    const align = new THREE.Quaternion().setFromUnitVectors(zAxis, new THREE.Vector3().fromArray(RING_NORMALS[axis]));
    const segs = [], dirs = [];
    for (let i = 0; i < RING_SEGMENTS; i++) {
      // 圆环管（有粗细，管径 0.014）
      const geo = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE, 6, 6, RING_SEG_ARC);
      geo.rotateZ(i * RING_SEG_ARC);            // 段起点角度
      geo.applyQuaternion(align);               // 环面法线 Z -> 轴方向
      const mat = new THREE.MeshBasicMaterial({ color: AXIS_RING_COLORS[axis], depthWrite: false, depthTest: false, transparent: true });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.axis = axis;
      mesh.userData.seg = i;
      mesh.renderOrder = GIZMO_RING_RENDER_ORDER;
      segs.push(mesh);
      gizmoRotateGroup.add(mesh); // 环跟随物体自己的坐标轴
      // 段中点方向（环平面内），用于判定「是否面向相机」
      const mid = (i + 0.5) * RING_SEG_ARC;
      dirs.push(new THREE.Vector3(Math.cos(mid), Math.sin(mid), 0).applyQuaternion(align).normalize());
    }
    gizmoRingSegs[axis] = segs;
    gizmoRingSegDirs[axis] = dirs;
  }
})();
// 外部视图环（绕相机朝向旋转）
export const gizmoViewRing = new THREE.Mesh(
  new THREE.TorusGeometry(VIEW_RING_RADIUS, VIEW_RING_TUBE, 10, 96),
  new THREE.MeshBasicMaterial({ color: paletteNum('text'), depthWrite: false, depthTest: false, transparent: true, side: THREE.DoubleSide })
);
gizmoViewRing.renderOrder = GIZMO_RING_RENDER_ORDER - 1;
gizmoViewRing.userData.view = true;
gizmoGroup.add(gizmoViewRing);

// —— 面移动器：三轴之间的矩形，悬浮在该面上，始终正对相机（billboard） ——
// 矩形固定朝向该面（法线沿该面正对的轴），颜色 = 该面正对的轴的颜色（如 XZ 面正对 Y 轴 → 绿色）
export const GIZMO_FACE_DEFS = {
  XY: { pos: [FACE_AT, FACE_AT, 0], normal: [0, 0, 1], get color() { return axisColorNum('Z'); } },    // 正对 Z → 蓝，位于 XY 面（z=0）
  XZ: { pos: [FACE_AT, 0, FACE_AT], normal: [0, 1, 0], get color() { return axisColorNum('Y'); } },    // 正对 Y → 绿，位于 XZ 面（y=0）
  YZ: { pos: [0, FACE_AT, FACE_AT], normal: [1, 0, 0], get color() { return axisColorNum('X'); } },    // 正对 X → 红，位于 YZ 面（x=0）
};
export const gizmoFaces = {};
// gizmo 面手柄（移动面/缩放面共用）：半透明填充 + 白色描边，固定朝向该面法线（不做 billboard）。
function buildGizmoFacePlane({ name, def, size, opacity, renderOrder, extra = null }) {
  const zAxis = new THREE.Vector3(0, 0, 1);
  const mat = new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
  const geo = new THREE.PlaneGeometry(size, size);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(def.pos[0], def.pos[1], def.pos[2]);
  mesh.quaternion.setFromUnitVectors(zAxis, new THREE.Vector3().fromArray(def.normal));
  mesh.userData.face = name;
  if (extra) extra(mesh);
  mesh.renderOrder = renderOrder;
  // 描边（跟随 mesh 一起动）
  const edge = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color: paletteNum('onAccent'), transparent: true, opacity: 0.9, depthWrite: false, depthTest: false })
  );
  edge.renderOrder = renderOrder + 1;
  mesh.add(edge);
  mesh.userData.edgeMat = edge.material; // 供 applySceneTheme 在切主题时重设描边色
  return mesh;
}
(function buildFacePlanes() {
  for (const [name, def] of Object.entries(GIZMO_FACE_DEFS)) {
    // 半透明填充 + 白色描边；提高不透明度、缩小尺寸
    const mesh = buildGizmoFacePlane({ name, def, size: FACE_SIZE, opacity: 0.8, renderOrder: GIZMO_FACE_RENDER_ORDER });
    gizmoFaces[name] = mesh;
    gizmoGroup.add(mesh);
  }
})();
// 移动控制器：柱身 + 锥头
export const gizmoArrows = {};
(function buildMoveArrows() {
  const defs = { X: [1, 0, 0, axisColorNum('X')], Y: [0, 1, 0, axisColorNum('Y')], Z: [0, 0, 1, axisColorNum('Z')] };
  const up = new THREE.Vector3(0, 1, 0);
  const shaftLen = ARROW_SHAFT_LEN, shaftR = ARROW_SHAFT_R;
  for (const [axis, [x, y, z, color]] of Object.entries(defs)) {
    const dir = new THREE.Vector3(x, y, z);
    const group = new THREE.Group();
    group.name = axis;
    // 柱身 + 实心锥头；锥头位置每帧按工具重设（见 updateGizmoFrame）
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 10), new THREE.MeshBasicMaterial({ color, depthWrite: false, depthTest: false, transparent: true }));
    shaft.position.y = shaftLen / 2;
    const head = new THREE.Mesh(new THREE.ConeGeometry(ARROW_HEAD_R, ARROW_HEAD_H, 14), new THREE.MeshBasicMaterial({ color, depthWrite: false, depthTest: false, transparent: true }));
    head.position.y = ARROW_HEAD_AT_MOVE;
    group.add(shaft); group.add(head);
    group.quaternion.setFromUnitVectors(up, dir);
    shaft.renderOrder = GIZMO_ARROW_RENDER_ORDER;
    head.renderOrder = GIZMO_ARROW_RENDER_ORDER;
    gizmoArrows[axis] = { group, shaft, head };
    gizmoGroup.add(group);
  }
})();

// —— 缩放控制器：轴端小方块 + 面手柄（面手柄同时缩面内两轴） ——
// 照移动箭头/面移动器的样子另建两套几何；轴连线直接用移动箭头柱身，缩放工具下只隐藏锥头。
export const GIZMO_SCALE_CUBE_SIZE = SCALE_CUBE_SIZE;   // 轴手柄方块边长
export const GIZMO_SCALE_CUBE_AT = SCALE_CUBE_AT;       // 轴手柄中心距（= 柱身末端）
export const GIZMO_SCALE_PLANE_SIZE = SCALE_PLANE_SIZE;
export const GIZMO_SCALE_PLANE_AT = SCALE_PLANE_AT;
export const GIZMO_SCALE_PLANE_DEFS = {
  XY: { pos: [SCALE_PLANE_AT, SCALE_PLANE_AT, 0], normal: [0, 0, 1], get color() { return axisColorNum('Z'); } },  // 正对 Z → 蓝
  XZ: { pos: [SCALE_PLANE_AT, 0, SCALE_PLANE_AT], normal: [0, 1, 0], get color() { return axisColorNum('Y'); } },  // 正对 Y → 绿
  YZ: { pos: [0, SCALE_PLANE_AT, SCALE_PLANE_AT], normal: [1, 0, 0], get color() { return axisColorNum('X'); } },  // 正对 X → 红
};
export const gizmoScaleHandles = {};   // { X: { group, cube }, ... }
export const gizmoScalePlanes = {};    // { XY: mesh, ... }
(function buildScaleHandles() {
  const defs = { X: [1, 0, 0, axisColorNum('X')], Y: [0, 1, 0, axisColorNum('Y')], Z: [0, 0, 1, axisColorNum('Z')] };
  const up = new THREE.Vector3(0, 1, 0);
  for (const [axis, [x, y, z, color]] of Object.entries(defs)) {
    const dir = new THREE.Vector3(x, y, z);
    const group = new THREE.Group();
    group.name = axis;
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(GIZMO_SCALE_CUBE_SIZE, GIZMO_SCALE_CUBE_SIZE, GIZMO_SCALE_CUBE_SIZE),
      new THREE.MeshBasicMaterial({ color, depthWrite: false, depthTest: false, transparent: true })
    );
    cube.position.y = GIZMO_SCALE_CUBE_AT;
    cube.renderOrder = GIZMO_ARROW_RENDER_ORDER;
    group.add(cube);
    group.quaternion.setFromUnitVectors(up, dir);
    gizmoScaleHandles[axis] = { group, cube };
    gizmoGroup.add(group);
  }
  for (const [name, def] of Object.entries(GIZMO_SCALE_PLANE_DEFS)) {
    const mesh = buildGizmoFacePlane({
      name, def, size: GIZMO_SCALE_PLANE_SIZE, opacity: 0.85, renderOrder: GIZMO_FACE_RENDER_ORDER + 2,
      extra: (m) => { m.userData.scalePlane = true; },   // 点击判定要区分「移动的面移动器」与「缩放的面手柄」
    });
    gizmoScalePlanes[name] = mesh;
    gizmoGroup.add(mesh);
  }
})();

// 操作轴提示线：拖拽移动/旋转的某个轴时，在 gizmo 中心画一条高亮轴线（与移动线同粗）
// 显示前 gizmo.js 会填好轴高亮色，这里的初始值只是中性前景色。
export const gizmoAxisHint = new THREE.Mesh(
  new THREE.CylinderGeometry(0.008, 0.008, 100.0, 6, 1, true), // 无限长（两端各 ±50，乘 gizmo scale 后远超屏幕）
  new THREE.MeshBasicMaterial({ color: paletteNum('text'), transparent: true, opacity: 0.95, depthWrite: false, depthTest: false })
);
gizmoAxisHint.renderOrder = GIZMO_ARROW_RENDER_ORDER + 1;
gizmoAxisHint.visible = false;
gizmoGroup.add(gizmoAxisHint);

export let camTransition = null;
export let planePulse = null; // 绘制平面切换时的轴线发光动画 { axis, t0, dur }
// 别的文件（axis-gizmo / main）往这里写相机过渡与绘制平面脉冲动画的状态。
export function setCamTransition(v) { camTransition = v; }
export function setPlanePulse(v) { planePulse = v; }

// —— 摄像机可视化（Blender 风格线框：机身 + 顶部把手 + 视锥线） ——
// 每个用户新建的摄像机一个 widget，自己的坐标里「前向 = -Z」（与 THREE 相机一致），位置朝向由 render.js 的
// updateCameraWidgets 按 cameraPoseAt 每帧填；视锥张角随 fov 变化，远端取景框随 fov/视口宽高比变化。
// 普通青色，当前激活的摄像机橙色高亮（切主题时由 applySceneTheme 重设）。
export let CAM_WIDGET_COLOR = paletteNum('camWidget');             // 普通摄像机线框
export let CAM_WIDGET_ACTIVE_COLOR = paletteNum('camWidgetActive'); // 激活摄像机高亮（与选中粒子描边橙同色系）

export const cameraWidgets = new THREE.Group();
scene.add(cameraWidgets);

// id -> { group, mat, bodyGeo, handleGeo, frustumGeo }
export const cameraWidgetMap = {};

// 创建单个摄像机 widget（只建几何体，不设位置朝向；位置朝向由 updateCameraWidgets 每帧填）。
export function buildCameraWidget() {
  const group = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: CAM_WIDGET_COLOR });

  // 机身：小长方体线框（前向 -Z 略突出）
  const bodyGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.34, 0.24, 0.44));
  const body = new THREE.LineSegments(bodyGeo, mat);
  body.position.z = 0.02;
  group.add(body);

  // 顶部把手（取景器）：机身顶部的扁横条
  const handleGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.26, 0.06, 0.16));
  const handle = new THREE.LineSegments(handleGeo, mat);
  handle.position.set(0, 0.15, -0.04);
  group.add(handle);

  // 视锥：4 条侧棱 + 远端取景框（8 线段 = 16 顶点），远端角随 fov/aspect 随时更新
  const frustumGeo = new THREE.BufferGeometry();
  frustumGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 3), 3));
  const frustum = new THREE.LineSegments(frustumGeo, mat);
  frustum.frustumCulled = false;
  group.add(frustum);

  cameraWidgets.add(group);
  return { group, mat, bodyGeo, handleGeo, frustumGeo };
}

// 移除并清理单个 widget。
export function removeCameraWidget(w) {
  cameraWidgets.remove(w.group);
  w.bodyGeo.dispose();
  w.handleGeo.dispose();
  w.frustumGeo.dispose();
  w.mat.dispose();
}
