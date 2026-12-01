// 渲染缓冲组装：把 animation-eval.js 算出的分量值写进 THREE BufferAttribute，
// 并在 rebuildPoints 里统一安排索引重建、UV 计算、gizmo/面板/树刷新。

import { advanceRibbonTextures, updatePreviewRibbon } from './ribbon-preview.js';
import { MAX_TRAIL_VERTICES, previewTrackedMotion, lastTrailSample } from '../effects/particle-motion-preview.js';
import { uvSceneCountAt } from '../effects/effect-preview.js';
import { trailLifetimeMs } from '../state/particle-render-options.js';
import { PARTICLE_SIZE_FACTOR, DEG2RAD, state } from '../state/constants.js';
import { points, selectedPoints, previewPoints, previewAdditivePoints, previewRibbon, previewAdditiveRibbon, particleRibbon, previewAdditiveMaterial, previewNormalMaterial, pointsPick, makeParticleQuadGeometry, texAtlasMap, camera, cameraWidgetMap, buildCameraWidget, removeCameraWidget } from './scene.js';
import { cameraPoseAt } from '../objects/cameras.js';
import { resolveUV, refreshUVPanel } from '../ui/texture-editor.js';
import { updateGizmo } from './gizmo.js';
import { drawTimeline, updatePropPanel } from '../ui/fx-panel.js';
import { evalUVInto, hasUvExpressions, evaledAutoFrames, evaledEffMaxFrame, textureSizeFactor } from '../objects/uv-eval.js';

import { buildParticleIndex, buildTrackIndex, buildGroupIndex, buildOpDeltaCache, buildGroupXforms, currentVisual, velOffsetAt, trackValueAt, trVersion, groupMemberIndexCache, groupXformCache, invalidateMaxMsCache, maxMs, particleValueAt, particleOrientAt } from '../objects/animation-eval.js';
import * as THREE from "three";

// 行主序 3x3 矩阵作用于「相对 pivot 的偏移」：M·(p - pivot) + pivot。
function mat3Point(m, px, py, pz, pivot) {
  const rx = px - pivot[0], ry = py - pivot[1], rz = pz - pivot[2];
  return [
    pivot[0] + m[0] * rx + m[1] * ry + m[2] * rz,
    pivot[1] + m[3] * rx + m[4] * ry + m[5] * rz,
    pivot[2] + m[6] * rx + m[7] * ry + m[8] * rz,
  ];
}

// 把拾取用点集的 position attribute 指向渲染实例的同一份 Float32Array，
// Raycaster 的 Points 拾取和 instanced quad 渲染用同一份数据（零拷贝）。
function syncPickGeometry(n, positionsArray) {
  const geo = pointsPick.geometry;
  const attr = geo.getAttribute('position');
  if (!attr || attr.array !== positionsArray) {
    geo.setAttribute('position', new THREE.BufferAttribute(positionsArray, 3));
  }
  geo.setDrawRange(0, n);
  geo.boundingSphere = null; // 位置已更新，下次拾取时重新计算包围球
}

// 复用几何体与实例缓冲：只有粒子数量变化时才重建，否则只更新数组内容（避免每帧 new/dispose 造成 GC 卡顿）。
// sizes 为每粒子 3 分量（sx, sy, billboard 标志；sx/sy 为四边形世界尺寸）。
// quats 为可选的非广告牌朝向四元数（缺省 = 单位四元数）。
// aQuat 缓冲里现在还有没有非单位值（决定下一帧要不要重传；见 writePointBuffers 里的 quatHadSpin 注释）。
export function setPointsGeometry(pts, positions, colors, sizes, quats = null) {
  const n = positions.length / 3;
  // 三个缓冲长度必须一致：instance attribute 长度对不上时，three 会在渲染流程里
  // 拿 undefined 的 array 建 buffer（报 "Cannot read properties of undefined (reading 'byteLength')"），
  // 而且崩的是渲染循环、不是这里，很难查。所以这里直接报出来。
  if (colors.length !== n * 4 || sizes.length !== n * 3 || (quats && quats.length !== n * 4)) {
    throw new Error(
      `setPointsGeometry 缓冲长度不匹配：positions=${positions.length}(=${n} 点) ` +
      `colors=${colors.length}(应为 ${n * 4}) sizes=${sizes.length}(应为 ${n * 3})` +
      (quats ? ` quats=${quats.length}(应为 ${n * 4})` : '')
    );
  }
  const geo = pts.geometry;
  const posAttr = geo && geo.getAttribute('aPosition');
  // noinspection JSUnresolvedVariable
  if (!geo || !posAttr || posAttr.array.length !== positions.length) {
    const newGeo = makeParticleQuadGeometry();
    newGeo.setAttribute('aPosition', new THREE.InstancedBufferAttribute(positions, 3));
    newGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 4));
    newGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 3));
    const q = quats || new Float32Array(n * 4);
    newGeo.setAttribute('aQuat', new THREE.InstancedBufferAttribute(q, 4));
    const old = pts.geometry;
    pts.geometry = newGeo;
    if (old) old.dispose();
  } else {
    // noinspection JSUnresolvedFunction
    posAttr.array.set(positions);
    // noinspection JSUnresolvedFunction
    geo.getAttribute('aColor').array.set(colors);
    // noinspection JSUnresolvedFunction
    geo.getAttribute('aSize').array.set(sizes);
    if (quats) {
      // noinspection JSUnresolvedFunction
      geo.getAttribute('aQuat').array.set(quats);
    }
  }
  pts.count = n;
  pts.geometry.getAttribute('aPosition').needsUpdate = true;
  pts.geometry.getAttribute('aColor').needsUpdate = true;
  pts.geometry.getAttribute('aSize').needsUpdate = true;
  pts.geometry.getAttribute('aQuat').needsUpdate = true;
}

// 主粒子缓冲的直写入口：返回几何体 instance attribute 的底层 Float32Array，调用方直接写入，
// 避免「先写中间数组再 array.set 复制一遍」的双份拷贝（20w 粒子每帧省约 1.8M 次 float 写）。
// 同时维护非广告牌朝向属性（aQuat）。
export function ensurePointsGeometry(pts, n) {
  const geo = pts.geometry;
  const posAttr = geo && geo.getAttribute('aPosition');
  // noinspection JSUnresolvedVariable
  if (!geo || !posAttr || posAttr.array.length !== n * 3) {
    const newGeo = makeParticleQuadGeometry();
    const positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 4);
    const sizes = new Float32Array(n * 3);
    const quats = new Float32Array(n * 4);
    newGeo.setAttribute('aPosition', new THREE.InstancedBufferAttribute(positions, 3));
    newGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 4));
    newGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 3));
    newGeo.setAttribute('aQuat', new THREE.InstancedBufferAttribute(quats, 4));
    const old = pts.geometry;
    pts.geometry = newGeo;
    if (old) old.dispose();
    if (pts === points) syncPickGeometry(n, positions);
    pts.count = n;
    return { positions, colors, sizes, quats };
  }
  pts.count = n;
  const pos = geo.getAttribute('aPosition');
  const col = geo.getAttribute('aColor');
  const size = geo.getAttribute('aSize');
  pos.needsUpdate = true;
  col.needsUpdate = true;
  size.needsUpdate = true;
  return {
    positions: pos.array, colors: col.array, sizes: size.array,
    quats: geo.getAttribute('aQuat') ? geo.getAttribute('aQuat').array : null,
  };
}

export let rpPos = null, rpCol = null, rpSize = null, rpSelPos = null, rpSelCol = null, rpSelSize = null;
export let rpQuat = null;
export let rpSelQuat = null;
export let rpSelUV = null, rpSelUVScale = null, rpSelUVAnim = null, rpSelUVTex = null, rpSelUVMode = null;
// 非广告牌朝向四元数换算的复用临时对象（每帧循环内避免分配）
const _orientEuler = new THREE.Euler();
const _orientQ = new THREE.Quaternion();
export let rpUV = null, rpUVScale = null, rpUVAnim = null, rpUVTex = null, rpUVMode = null;
// 动画贴图粒子缓存的「已算好的 UV 字段」，给 updateAnimatedUV 空闲时按真实时间推进（避免逐帧重算表达式）。
export let rpAnimStart = null, rpAnimStep = null, rpAnimFps = null, rpAnimMax = null;
// aQuat 缓冲里当前有没有非单位值。初值 true：新建的缓冲是全 0（不是单位四元数），第一次必须传一遍
// 才能让广告牌粒子的四边形朝向正确，见 writePointBuffers 里的 quatDirty。
let quatHadSpin = true;
// 粒子 UV 求值的复用输出（fill 模式下强制全图采样）
export const UVOUT = { mode: 0, au0: 0, av0: 0, au1: 0, av1: 0, sx: 0, sy: 0, sw: 16, sh: 16, stepx: 16, stepy: 0, fps: 1, maxFrame: 1, tw: 16, th: 16 };
// 逐粒子 UV 字段求值的复用输出（有表达式用表达式，没有用数值）。
export const UV_EVAL = { uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0], fps: 1, maxFrame: 1 };

// 用「已算好的字段」计算单个粒子的 uv 渲染参数（写进复用 out），没贴图时 mode=0。
// uv 是 resolveUV 的结果，tex 是 texAtlasMap 条目，evaled 是 evalUVInto 的输出。
export function computeParticleUVFrom(uv, tex, evaled, out) {
  out.au0 = tex.u0; out.av0 = tex.v0; out.au1 = tex.u1; out.av1 = tex.v1;
  out.tw = tex.w; out.th = tex.h;
  if (uv.mode === 'fill') {
    out.sx = 0; out.sy = 0; out.sw = tex.w; out.sh = tex.h;
    out.mode = 2;
  } else if (uv.mode === 'animated') {
    const maxF = evaledEffMaxFrame(evaled, evaledAutoFrames(evaled, tex.w, tex.h));
    const off = animatedUVOffsetAt(evaled.uvStart, evaled.uvStep, evaled.fps, maxF, uv.loop, tex.w, tex.h);
    out.sx = off[0]; out.sy = off[1];
    // uvSize 为 0 时使用贴图大小（铺满整张贴图）
    out.sw = evaled.uvSize[0] > 0 ? evaled.uvSize[0] : tex.w; out.sh = evaled.uvSize[1] > 0 ? evaled.uvSize[1] : tex.h;
    out.stepx = 0; out.stepy = 0;   // 帧已计入偏移，shader 不再动画
    out.fps = evaled.fps;
    out.maxFrame = maxF;
    out.mode = 1;                    // 按静态矩形采样（偏移已含帧）
  } else {
    out.sx = evaled.uvStart[0]; out.sy = evaled.uvStart[1];
    out.sw = evaled.uvSize[0] > 0 ? evaled.uvSize[0] : tex.w; out.sh = evaled.uvSize[1] > 0 ? evaled.uvSize[1] : tex.h;
    out.mode = 1;
  }
  return uv;
}

// 表达式在采样时求一次；图集翻页时仅重算归一化后的四条边。
export function ribbonTextureSampler(uv, tex, ctx) {
  const values = { uvStart: [0, 0], uvStep: [0, 0], uvSize: [0, 0] };
  evalUVInto(uv, ctx, values);
  const bounds = [0, 0, 0, 0], sample = {};
  const clamp = value => Math.max(0, Math.min(1, value));
  return {
    animated: uv.mode === 'animated',
    rect() {
      computeParticleUVFrom(uv, tex, values, sample);
      const w = tex.u1 - tex.u0, h = tex.v1 - tex.v0;
      bounds[0] = tex.u0 + w * clamp(sample.sx / tex.w);
      bounds[1] = tex.v0 + h * clamp(sample.sy / tex.h);
      bounds[2] = tex.u0 + w * clamp((sample.sx + sample.sw) / tex.w);
      bounds[3] = tex.v0 + h * clamp((sample.sy + sample.sh) / tex.h);
      return bounds;
    },
  };
}

// 动画贴图 UV 帧的时间来源（秒）。播放或拖动时间轴时，帧由当前时间轴刻度决定（所有粒子同步到
// 时间轴，方便预览整体动画流程）；暂停空闲时按真实时间循环播放，方便单独预览贴图动画。
// state.time 是毫秒，所以除以 1000 换算成秒。
export function uvDriveSeconds() {
  if (state.playing || state.scrubbing) return state.time / 1000;
  return performance.now() / 1000;
}

/**
 * 动画贴图当前帧的行主 flipbook 偏移 [sx, sy]（帧号按 uvDriveSeconds 的 float64 算，
 * 和贴图预览 currentUVFrame、游戏端 currentUvStart 同一套算法、结果相同）。
 * start/step/fps/maxFrame 用已算好的字段（有表达式用表达式，没有用数值）。
 */
export function animatedUVOffsetAt(start, step, fps, maxFrame, loop, texW) {
  const raw = Math.floor(uvDriveSeconds() * Math.max(0.001, fps));
  const frame = loop ? ((raw % maxFrame) + maxFrame) % maxFrame : Math.min(raw, maxFrame - 1);
  const stepx = step[0] || 0, stepy = step[1] || 0;
  const cols = (stepx > 0 && start[0] < texW) ? Math.floor((texW - 1 - start[0]) / stepx) + 1 : 1;
  return [start[0] + stepx * (frame % cols), start[1] + stepy * Math.floor(frame / cols)];
}

/** 有没有动画贴图粒子（决定是否需要每帧小步推进 UV 帧）。 */
export let hasAnimatedTex = false;

/** 每帧只推进动画贴图粒子的 sx/sy（很轻，不重建位置/颜色/整段缓冲区）。 */
export function updateAnimatedUV() {
  advanceRibbonTextures(particleRibbon);
  if (!hasAnimatedTex) return;
  if (typeof resolveUV !== 'function') return;
  const attr = points.geometry.getAttribute('aUVScale');
  if (!attr) return;
  const arr = attr.array;
  const n = state.particles.length;
  if (!rpAnimStart || rpAnimStart.length !== n * 2) return;
  let changed = false;
  for (let i = 0; i < n; i++) {
    const p = state.particles[i];
    const uv = resolveUV(p).uv;
    if (!uv || uv.mode !== 'animated' || !uv.texture) continue;
    const tex = texAtlasMap[uv.texture];
    if (!tex) continue;
    const off = animatedUVOffsetAt(
      [rpAnimStart[i * 2], rpAnimStart[i * 2 + 1]],
      [rpAnimStep[i * 2], rpAnimStep[i * 2 + 1]],
      rpAnimFps[i],
      rpAnimMax[i],
      uv.loop,
      tex.w,
      tex.h,
    );
    arr[i * 4] = off[0];
    arr[i * 4 + 1] = off[1];
    changed = true;
  }
  if (changed) { attr.needsUpdate = true; _pointsFresh = false; }
}

// 设置 UV 相关 instance attribute（在几何体重建后调用）
export function setPointUVAttributes(geo, uvs) {
  const defs = [
    ['aUV', uvs.uv, 4],
    ['aUVScale', uvs.uvScale, 4],
    ['aUVAnim', uvs.uvAnim, 4],
    ['aUVTex', uvs.uvTex, 2],
    ['aUVMode', uvs.uvMode, 1],
  ];
  for (const [name, arr, itemSize] of defs) {
    let attr = geo.getAttribute(name);
    if (!attr || attr.array.length !== arr.length) {
      attr = new THREE.InstancedBufferAttribute(new Float32Array(arr.length), itemSize);
      geo.setAttribute(name, attr);
    }
    attr.array.set(arr);
    attr.needsUpdate = true;
  }
}

function rebuildIndexes() {
  invalidateMaxMsCache();
  buildParticleIndex();
  buildTrackIndex();
  buildGroupIndex();
}

// 多属主或带自身轨道的粒子使用完整变换，速度位移由各路径统一叠加。
function readVisualFallback(p) {
  const v = currentVisual(p);
  return [v.pos[0], v.pos[1], v.pos[2],
          v.color[0], v.color[1], v.color[2], v.color[3],
          v.scale[0], v.scale[1]];
}

function writePointBuffers(full) {
  buildOpDeltaCache(state.time);
  buildGroupXforms(state.time);
  const T = state.time;
  const n = state.particles.length;
  if (!rpUV || rpUV.length !== n * 4) rpUV = new Float32Array(n * 4);
  if (!rpUVScale || rpUVScale.length !== n * 4) rpUVScale = new Float32Array(n * 4);
  if (!rpUVAnim || rpUVAnim.length !== n * 4) rpUVAnim = new Float32Array(n * 4);
  if (!rpUVTex || rpUVTex.length !== n * 2) rpUVTex = new Float32Array(n * 2);
  if (!rpUVMode || rpUVMode.length !== n) rpUVMode = new Float32Array(n);
  if (!rpAnimStart || rpAnimStart.length !== n * 2) rpAnimStart = new Float32Array(n * 2);
  if (!rpAnimStep || rpAnimStep.length !== n * 2) rpAnimStep = new Float32Array(n * 2);
  if (!rpAnimFps || rpAnimFps.length !== n) rpAnimFps = new Float32Array(n);
  if (!rpAnimMax || rpAnimMax.length !== n) rpAnimMax = new Float32Array(n);
  if (!rpQuat || rpQuat.length !== n * 4) rpQuat = new Float32Array(n * 4);
  const mainGeo = ensurePointsGeometry(points, n);
  const positions = mainGeo.positions, colors = mainGeo.colors, sizes = mainGeo.sizes;
  const quats = mainGeo.quats || rpQuat;
  const motionChunk = { positions, colors, sizes, quats };
  const trails = [];
  let trailBudget = MAX_TRAIL_VERTICES;
  let trailsTruncated = false;
  rpPos = positions; rpCol = colors; rpSize = sizes;
  const hasAnyTexture = Object.keys(texAtlasMap).length > 0;
  const memberIdx = groupMemberIndexCache;
  const hasGroups = memberIdx.size > 0;
  const xforms = groupXformCache;
  const SZF = PARTICLE_SIZE_FACTOR;
  hasAnimatedTex = false; // 主循环顺带统计动画贴图粒子，避免额外整表扫描
  // UV 表达式求值复用的 this 上下文（只对有表达式的粒子填，避免每粒子分配）。
  const uvCtxOut = { pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1 };
  const uvCounts = new Map();
  function countAt(time) {
    if (!uvCounts.has(time)) uvCounts.set(time, uvSceneCountAt(state, time));
    return uvCounts.get(time);
  }
  const uvCtx = { i: 0, get n() { return countAt(this.t); }, t: T, dt: 0, duration: maxMs(), life: -1, uv_x: 0, uv_y: 0, vars: {}, out: uvCtxOut };
  // 顺带收集选中粒子（含其在 state.particles 里的下标，供选中描边的 UV 求值复用）
  const selEntries = [];
  // aQuat 这一帧要不要重传。值只有两种情况：广告牌粒子的恒定单位四元数 (0,0,0,1)、非广告牌粒子的
  // 逐粒子自转换算值。广告牌重写的是同一个常量值，重传没有任何意义；但**上一帧**整条缓冲里如果
  // 还有非单位值，这一帧全变广告牌时必须传一次把它们刷回单位值。_quatHasSpin 就是「缓冲里现在还
  // 有没有非单位值」，用它决定要不要上传，也决定要不要刷新它。
  let quatDirty = false;
  const velocityOffset = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const p = state.particles[i];
    if (state.selected.size > 0 && state.selected.has(p.id)) selEntries.push({ p, i });
    let px, py, pz, cr, cg, cb, ca, ssx, ssy;
    const inGroup = hasGroups && memberIdx.has(p.id);
    const tr = (p._trVersion === trVersion) ? p._tr : null;
    if (tr && !inGroup) {
      // 自己 set 轨道的快速路径（无组）
      px = tr[0] ? trackValueAt(tr[0], T, p.pos[0]) : p.pos[0];
      py = tr[1] ? trackValueAt(tr[1], T, p.pos[1]) : p.pos[1];
      pz = tr[2] ? trackValueAt(tr[2], T, p.pos[2]) : p.pos[2];
      cr = tr[3] ? trackValueAt(tr[3], T, p.color[0]) : p.color[0];
      cg = tr[4] ? trackValueAt(tr[4], T, p.color[1]) : p.color[1];
      cb = tr[5] ? trackValueAt(tr[5], T, p.color[2]) : p.color[2];
      ca = tr[6] ? trackValueAt(tr[6], T, p.color[3]) : p.color[3];
      ssx = tr[7] ? trackValueAt(tr[7], T, p.scale[0]) : p.scale[0];
      ssy = tr[8] ? trackValueAt(tr[8], T, p.scale[1]) : p.scale[1];
    } else if (!tr && inGroup) {
      const gs = memberIdx.get(p.id);
      let xf = null;
      if (gs.size === 1) xf = xforms.get(gs.values().next().value);
      if (xf) {
        // 单组快速路径：set 覆盖 → 组整体缩放 → 组旋转 → op 增量 → vel 积分
        if (xf.hasSet) {
          px = xf.setTr[0] ? trackValueAt(xf.setTr[0], T, p.pos[0]) : p.pos[0];
          py = xf.setTr[1] ? trackValueAt(xf.setTr[1], T, p.pos[1]) : p.pos[1];
          pz = xf.setTr[2] ? trackValueAt(xf.setTr[2], T, p.pos[2]) : p.pos[2];
          cr = xf.setTr[3] ? trackValueAt(xf.setTr[3], T, p.color[0]) : p.color[0];
          cg = xf.setTr[4] ? trackValueAt(xf.setTr[4], T, p.color[1]) : p.color[1];
          cb = xf.setTr[5] ? trackValueAt(xf.setTr[5], T, p.color[2]) : p.color[2];
          ca = xf.setTr[6] ? trackValueAt(xf.setTr[6], T, p.color[3]) : p.color[3];
          ssx = p.scale[0]; ssy = p.scale[1];
        } else {
          px = p.pos[0]; py = p.pos[1]; pz = p.pos[2];
          cr = p.color[0]; cg = p.color[1]; cb = p.color[2]; ca = p.color[3];
          ssx = p.scale[0]; ssy = p.scale[1];
        }
        if (xf.hasScale) {
          const pivot = xf.pivot || [0, 0, 0];
          const sc = xf.scale;
          px = pivot[0] + (px - pivot[0]) * sc[0];
          py = pivot[1] + (py - pivot[1]) * sc[1];
          pz = pivot[2] + (pz - pivot[2]) * sc[2];
        }
        if (xf.hasSpin) {
          [px, py, pz] = mat3Point(xf.spinMat, px, py, pz, xf.pivot || [0, 0, 0]);
        }
        if (xf.hasRot) {
          [px, py, pz] = mat3Point(xf.orbitMat, px, py, pz, xf.orbitCenter || [0, 0, 0]);
        }
        if (xf.hasOp) {
          px += xf.op[0]; py += xf.op[1]; pz += xf.op[2];
          cr += xf.op[3]; cg += xf.op[4]; cb += xf.op[5]; ca += xf.op[6];
          // scl op 已并入 xf.scale（位置级缩放），不再叠加粒子大小
        }
      } else {
        [px, py, pz, cr, cg, cb, ca, ssx, ssy] = readVisualFallback(p);
      }
    } else if (!tr && !inGroup) {
      [px, py, pz] = p.pos;
      [cr, cg, cb, ca] = p.color;
      ssx = p.scale[0]; ssy = p.scale[1];
    } else {
      // 自身轨道 + 组：走完整求值
      [px, py, pz, cr, cg, cb, ca, ssx, ssy] = readVisualFallback(p);
    }
    velOffsetAt(p, T, velocityOffset);
    px += velocityOffset[0]; py += velocityOffset[1]; pz += velocityOffset[2];
    // 入场/寿命开关控制：t<st 隐藏、有限 life 到期隐藏；fade 预设做入场 alpha 渐显。
    const gst = p.st || 0;
    let vis;
    const plife = typeof p.life === 'number' ? p.life : -1;
    vis = T >= gst ? 1 : 0;
    if (vis > 0 && plife >= 0 && T - gst >= plife) vis = 0;
    if (vis > 0 && p.ent && p.ent.p === 'fade') {
      const fd = p.ent.d || 5;
      if (T - gst < fd) vis *= Math.max(0, (T - gst) / fd);
    }
    ca *= vis;
    positions[i * 3] = px; positions[i * 3 + 1] = py; positions[i * 3 + 2] = pz;
    colors[i * 4] = cr; colors[i * 4 + 1] = cg; colors[i * 4 + 2] = cb; colors[i * 4 + 3] = ca;
    let texScale = 1;
    if (hasAnyTexture) {
      UVOUT.mode = 0;
      const uv = resolveUV(p).uv;
      const tex = (uv && uv.texture) ? texAtlasMap[uv.texture] : null;
      if (uv && tex) {
        if (hasUvExpressions(uv)) {
          uvCtx.i = i;
          uvCtx.n = n;
          uvCtx.t = T;
          uvCtx.life = plife;
          uvCtx.uv_x = 0; uvCtx.uv_y = 0;
          uvCtxOut.pos[0] = px; uvCtxOut.pos[1] = py; uvCtxOut.pos[2] = pz;
          uvCtxOut.color[0] = cr; uvCtxOut.color[1] = cg; uvCtxOut.color[2] = cb; uvCtxOut.color[3] = ca;
          const vel = particleValueAt(p, 'vel', T);
          uvCtxOut.vel[0] = vel[0]; uvCtxOut.vel[1] = vel[1]; uvCtxOut.vel[2] = vel[2];
          uvCtxOut.scale = ssx;
          uvCtxOut.glow = !!p.glow;
          uvCtxOut.light = p.lightLevel || 0;
          uvCtxOut.life = plife;
          evalUVInto(uv, uvCtx, UV_EVAL);
        } else {
          evalUVInto(uv, null, UV_EVAL);
        }
        computeParticleUVFrom(uv, tex, UV_EVAL, UVOUT);
        if (uv.mode === 'animated') {
          hasAnimatedTex = true;
          const i2 = i * 2;
          rpAnimStart[i2] = UV_EVAL.uvStart[0];
          rpAnimStart[i2 + 1] = UV_EVAL.uvStart[1];
          rpAnimStep[i2] = UV_EVAL.uvStep[0];
          rpAnimStep[i2 + 1] = UV_EVAL.uvStep[1];
          rpAnimFps[i] = UV_EVAL.fps;
          rpAnimMax[i] = UVOUT.maxFrame;
        }
        // 贴图大小缩放：使用用户设置的 texSize（控制粒子显示大小），基准 16px
        texScale = textureSizeFactor(uv, tex.w, tex.h);
      }
      const i4 = i * 4, i2 = i * 2;
      rpUV[i4] = UVOUT.au0; rpUV[i4 + 1] = UVOUT.av0; rpUV[i4 + 2] = UVOUT.au1; rpUV[i4 + 3] = UVOUT.av1;
      rpUVScale[i4] = UVOUT.sx; rpUVScale[i4 + 1] = UVOUT.sy; rpUVScale[i4 + 2] = UVOUT.sw; rpUVScale[i4 + 3] = UVOUT.sh;
      rpUVAnim[i4] = UVOUT.stepx; rpUVAnim[i4 + 1] = UVOUT.stepy; rpUVAnim[i4 + 2] = UVOUT.fps; rpUVAnim[i4 + 3] = UVOUT.maxFrame;
      rpUVTex[i2] = UVOUT.tw; rpUVTex[i2 + 1] = UVOUT.th;
      rpUVMode[i] = UVOUT.mode;
    }
    const sx = ssx * SZF * texScale, sy = ssy * SZF * texScale;
    if (vis === 0) {
      sizes[i * 3] = 0; sizes[i * 3 + 1] = 0;   // 尺寸归零 → 没有像素可画，预览层完全隐藏
    } else {
      sizes[i * 3] = sx > 0.02 ? sx : 0.02;
      sizes[i * 3 + 1] = sy > 0.02 ? sy : 0.02;
    }
    // 非广告牌朝向：把朝 +Z 的四边形按自转旋转（billboard 时不用四元数）
    const orient = particleOrientAt(p, T);
    if (orient.billboard) {
      sizes[i * 3 + 2] = 1;
      // 广告牌模式在顶点着色器里按相机右/上轴展开四边形，根本不看 aQuat，这里只要它是单位四元数。
      // 上一帧整条缓冲已经是单位值（quatHadSpin 为 false）时，这 4 次写是纯开销，直接不写。
      if (quatHadSpin) {
        quats[i * 4] = 0; quats[i * 4 + 1] = 0; quats[i * 4 + 2] = 0; quats[i * 4 + 3] = 1;
      }
    } else {
      sizes[i * 3 + 2] = 0;
      quatDirty = true;
      // local = intrinsic XYZ（Rx·Ry·Rz）；world = extrinsic（Rz·Ry·Rx），与 spinMatrix 一致
      _orientEuler.set(orient.rot[0] * DEG2RAD, orient.rot[1] * DEG2RAD, orient.rot[2] * DEG2RAD, orient.space === 'local' ? 'XYZ' : 'ZYX');
      _orientQ.setFromEuler(_orientEuler);
      quats[i * 4] = _orientQ.x; quats[i * 4 + 1] = _orientQ.y;
      quats[i * 4 + 2] = _orientQ.z; quats[i * 4 + 3] = _orientQ.w;
    }
    const end = plife >= 0 ? gst + plife : Infinity;
    const linger = trailLifetimeMs(p.renderOptions);
    if (T >= gst && T < end + linger && (p.renderOptions?.alignVelocity || p.renderOptions?.trailTicks)) {
      const positionAt = time => {
        const pos = !tr && !inGroup ? p.pos : particleValueAt(p, 'pos', time);
        const offset = velOffsetAt(p, time);
        return pos.map((v, axis) => v + offset[axis]);
      };
      const at = T >= end ? lastTrailSample(end, gst) : T;
      let frozen = null;
      if (T >= end) {
        const color = particleValueAt(p, 'col', at);
        if (p.ent?.p === 'fade') color[3] *= Math.min(1, (at - gst) / (p.ent.d || 5));
        const scaleY = particleValueAt(p, 'scl', at)[1];
        frozen = { color, halfWidth: Math.max(0.02, scaleY * SZF * texScale) * 0.5, opacity: 1 - (T - end) / linger };
      }
      const { aligned, trail } = previewTrackedMotion(p.renderOptions, motionChunk, i, at, gst, positionAt, trailBudget, frozen);
      if (aligned) quatDirty = true;
      if (trail) {
        if (trail.widths.length) {
          const uv = hasAnyTexture && resolveUV(p).uv;
          const tex = uv?.texture && texAtlasMap[uv.texture];
          if (tex) {
            let ctx = uvCtx;
            if (frozen && hasUvExpressions(uv)) {
              ctx = Object.assign(Object.create(uvCtx), { t: at, out: { ...uvCtxOut, pos: positionAt(at), color: frozen.color,
                vel: particleValueAt(p, 'vel', at), scale: particleValueAt(p, 'scl', at)[0] } });
            }
            const sampler = ribbonTextureSampler(uv, tex, ctx);
            trail.textureFor = () => sampler;
          }
          trails.push(trail);
        }
        trailBudget -= trail.widths.length;
        if (trail.truncated) trailsTruncated = true;
      }
    }
  }
  updatePreviewRibbon(particleRibbon, trails);
  const trailStatus = document.getElementById('particle-trail-limit');
  if (trailStatus) trailStatus.hidden = !trailsTruncated;
  // 全广告牌且上一帧也全广告牌 → 缓冲里本来就只有单位值，不必重传（省掉整条 aQuat 的每帧上传）。
  const attrQ = points.geometry.getAttribute('aQuat');
  if (attrQ && (quatDirty || quatHadSpin)) attrQ.needsUpdate = true;
  quatHadSpin = quatDirty;
  // 位置缓冲已直接更新：让拾取点集下次拾取时重算包围球（Raycaster 靠它做射线初筛）。
  if (pointsPick.geometry) pointsPick.geometry.boundingSphere = null;
  const uvAttr = points.geometry.getAttribute('aUV');
  if (hasAnyTexture || !uvAttr || uvAttr.array.length !== n * 4) {
    setPointUVAttributes(points.geometry, { uv: rpUV, uvScale: rpUVScale, uvAnim: rpUVAnim, uvTex: rpUVTex, uvMode: rpUVMode });
  }

  const sel = selEntries;
  if (!rpSelPos || rpSelPos.length !== sel.length * 3) rpSelPos = new Float32Array(sel.length * 3);
  if (!rpSelCol || rpSelCol.length !== sel.length * 4) rpSelCol = new Float32Array(sel.length * 4);
  if (!rpSelSize || rpSelSize.length !== sel.length * 3) rpSelSize = new Float32Array(sel.length * 3);
  if (!rpSelQuat || rpSelQuat.length !== sel.length * 4) rpSelQuat = new Float32Array(sel.length * 4);
  if (!rpSelUV || rpSelUV.length !== sel.length * 4) rpSelUV = new Float32Array(sel.length * 4);
  if (!rpSelUVScale || rpSelUVScale.length !== sel.length * 4) rpSelUVScale = new Float32Array(sel.length * 4);
  if (!rpSelUVAnim || rpSelUVAnim.length !== sel.length * 4) rpSelUVAnim = new Float32Array(sel.length * 4);
  if (!rpSelUVTex || rpSelUVTex.length !== sel.length * 2) rpSelUVTex = new Float32Array(sel.length * 2);
  if (!rpSelUVMode || rpSelUVMode.length !== sel.length) rpSelUVMode = new Float32Array(sel.length);
  const spos = rpSelPos, ssiz = rpSelSize;
  for (let j = 0; j < sel.length; j++) {
    const p = sel[j].p, pi = sel[j].i;
    const v = currentVisual(p);
    spos[j * 3] = positions[pi * 3]; spos[j * 3 + 1] = positions[pi * 3 + 1]; spos[j * 3 + 2] = positions[pi * 3 + 2];
    // 描边着色器按粒子显示颜色（实例色 × 贴图）的亮度选白/黑边，颜色和主渲染同一套数据
    rpSelCol[j * 4] = v.color[0]; rpSelCol[j * 4 + 1] = v.color[1]; rpSelCol[j * 4 + 2] = v.color[2]; rpSelCol[j * 4 + 3] = v.color[3];
    // 与主循环一致：使用用户设置的 texSize 计算粒子尺寸
    const uv = resolveUV(p).uv;
    const tex = (uv && uv.texture) ? texAtlasMap[uv.texture] : null;
    const texScale = textureSizeFactor(uv, tex?.w, tex?.h);
    // 隐藏粒子的描边仍可用于编辑。可见粒子直接沿用主渲染的拉伸与朝向。
    ssiz[j * 3] = sizes[pi * 3] || Math.max(0.02, v.scale[0] * PARTICLE_SIZE_FACTOR * texScale);
    ssiz[j * 3 + 1] = sizes[pi * 3 + 1] || Math.max(0.02, v.scale[1] * PARTICLE_SIZE_FACTOR * texScale);
    ssiz[j * 3 + 2] = sizes[pi * 3 + 2];
    rpSelQuat.set(quats.subarray(pi * 4, pi * 4 + 4), j * 4);
    // 选中描边的贴图采样参数（和主循环同一套）：贴图黑时描边转白
    if (uv && tex) {
      if (hasUvExpressions(uv)) {
        const ctxOut = { pos: [spos[j * 3], spos[j * 3 + 1], spos[j * 3 + 2]], color: v.color.slice(), vel: particleValueAt(p, 'vel', T), scale: v.scale[0], glow: !!p.glow, light: p.lightLevel || 0, life: -1 };
        const ctx = { i: pi, get n() { return countAt(T); }, t: T, dt: 0, duration: maxMs(), life: -1, uv_x: 0, uv_y: 0, vars: {}, out: ctxOut };
        evalUVInto(uv, ctx, UV_EVAL);
      } else {
        evalUVInto(uv, null, UV_EVAL);
      }
      computeParticleUVFrom(uv, tex, UV_EVAL, UVOUT);
      const j4 = j * 4;
      rpSelUV[j4] = UVOUT.au0; rpSelUV[j4 + 1] = UVOUT.av0; rpSelUV[j4 + 2] = UVOUT.au1; rpSelUV[j4 + 3] = UVOUT.av1;
      rpSelUVScale[j4] = UVOUT.sx; rpSelUVScale[j4 + 1] = UVOUT.sy; rpSelUVScale[j4 + 2] = UVOUT.sw; rpSelUVScale[j4 + 3] = UVOUT.sh;
      rpSelUVAnim[j4] = UVOUT.stepx; rpSelUVAnim[j4 + 1] = UVOUT.stepy; rpSelUVAnim[j4 + 2] = UVOUT.fps; rpSelUVAnim[j4 + 3] = UVOUT.maxFrame;
      rpSelUVTex[j * 2] = UVOUT.tw; rpSelUVTex[j * 2 + 1] = UVOUT.th;
      rpSelUVMode[j] = UVOUT.mode;
    }
  }
  setPointsGeometry(selectedPoints, spos, rpSelCol, ssiz, rpSelQuat);
  // UV attribute 每次都写（没贴图时全 0、mode=0），避免 shader 读到缺失 attribute 的垃圾值
  setPointUVAttributes(selectedPoints.geometry, { uv: rpSelUV, uvScale: rpSelUVScale, uvAnim: rpSelUVAnim, uvTex: rpSelUVTex, uvMode: rpSelUVMode });

  updateGizmo();
  drawTimeline();
  if (full !== false) {
    updatePropPanel();
    if (typeof refreshUVPanel === 'function' && document.getElementById('pane-uv') && document.getElementById('pane-uv').classList.contains('active')) refreshUVPanel();
  }
}

// —— 空闲帧跳过 ——
// 播放头不动、又没人改数据时，一帧里逐粒子重算出来的结果与上一帧逐字节相同，逐段重算只是
// 把它们再抄一遍。主循环用这两个接口跳过这种帧，把 5000 段规模下
// 每帧约 1.9ms 的重复劳动省掉（时间轴画布与 renderer.render 照旧每帧走，画面不会停）。
// 「有人改过数据」由写侧如实上报：所有编辑入口最终都落到 rebuildPoints；若它们之后又自己写了
// 属性（如 updateAnimatedUV），那里的写入会把 fresh 重新置回 false，跳过不会吃掉这次写入。
let _pointsFresh = false;
/** 有没有「重建之后又发生的属性写入」等着下一帧画出来。 */
export function pointsNeedRebuild() { return !_pointsFresh; }
/** 渲染主循环重建完一帧后调用：此后到下次写入前，都算「与这一帧相同」。 */
export function markPointsDrawn() { _pointsFresh = true; }

// 结构变化后的完整刷新：重建索引并写缓冲。
export function rebuildPoints(full) {
  rebuildIndexes();
  writePointBuffers(full);
  _pointsFresh = true;
}

// 播放/拖动时间轴专用：结构未变、仅 time 变化，跳过索引重建以降低帧耗时。
export function rebuildPointsTime(full) {
  writePointBuffers(full);
  _pointsFresh = true;
    }

export function setPreview(positions) {
  const n = positions.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), siz = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = positions[i][0]; pos[i * 3 + 1] = positions[i][1]; pos[i * 3 + 2] = positions[i][2];
    col[i * 4] = 1; col[i * 4 + 1] = 1; col[i * 4 + 2] = 1; col[i * 4 + 3] = 0.6;
    siz[i * 3] = PARTICLE_SIZE_FACTOR; siz[i * 3 + 1] = PARTICLE_SIZE_FACTOR; siz[i * 3 + 2] = 1;
  }
  setPointsGeometry(previewPoints, pos, col, siz);
  // 预览点复用 pointsMaterial（shader 声明了 UV attributes）：补齐全 0 的 UV 数据，
  // 避免 attribute 缺失时被 shader 读到垃圾值而随机采样贴图（表现为透明/花屏）
  setPointUVAttributes(previewPoints.geometry, {
    uv: new Float32Array(n * 4), uvScale: new Float32Array(n * 4), uvAnim: new Float32Array(n * 4),
    uvTex: new Float32Array(n * 2), uvMode: new Float32Array(n),
  });
}

// 近景淡出（近似）：粒子靠近相机时按距离降低透明度。**不是软粒子**——没有深度缓冲，
// 这里只是「离相机越近越透明」的距离近似（做不到真软粒子就如实命名，别写成软粒子）。
export const NEAR_FADE_RANGE = [0.35, 1.2];   // [开始衰减的距离, 完全透明的距离]，世界单位

export function clearPreview() {
  updatePreviewRibbon(previewRibbon);
  updatePreviewRibbon(previewAdditiveRibbon);
  setPointsGeometry(previewPoints, new Float32Array(0), new Float32Array(0), new Float32Array(0));
  setPointsGeometry(previewAdditivePoints, new Float32Array(0), new Float32Array(0), new Float32Array(0));
  // 预览没了就把材质与淡出恢复成默认（uCamFade [0,0] = 关闭；关闭时必须明确跳过乘法，
  // 写成 [0,1e9] 会让 smoothstep 数值上 ≈0，把所有粒子 alpha 压没）
  previewPoints.material = previewNormalMaterial;
  previewAdditivePoints.material = previewAdditiveMaterial;
  previewNormalMaterial.uniforms.uCamFade.value = [0.0, 0.0];
  previewAdditiveMaterial.uniforms.uCamFade.value = [0.0, 0.0];
}

// 效果预览：直接收 Float32Array 缓冲区（positions 3/点、colors 4/点、sizes 3/点、quats 4/点），
// 和 `../effects/effect-preview.js` 的输出格式一样——省掉「数组套数组」那一层转换，
// 预览点数上千时那一层转换本身就够慢。colors/sizes 缺省时给中性值（白色、尺寸 1）。
// quats 是粒子自转朝向（缺省 = 单位四元数）：着色器的 billboard 分支拿它转相机平面，
// 于是「自转」在广告牌上也看得见。
export function setPreviewBuffers(positions, colors, sizes, blend, quats) {
  const n = Math.floor((positions ? positions.length : 0) / 3);
  if (n <= 0) { clearPreview(); return; }
  // 混合模式跟随效果层（additive 用加法材质）：预览不能比游戏「更朴素」或「更亮」，那是骗人
  previewPoints.material = blend === 'additive' ? previewAdditiveMaterial : previewNormalMaterial;
  // 近景淡出只在预览上开（材质有自己的 uniforms，不会影响旧粒子）
  previewPoints.material.uniforms.uCamFade.value = NEAR_FADE_RANGE.slice();
  const pos = positions instanceof Float32Array && positions.length === n * 3 ? positions : new Float32Array(positions || []);
  const col = (colors && colors.length >= n * 4) ? colors : new Float32Array(n * 4).fill(1);
  const siz = (sizes && sizes.length >= n * 3) ? sizes : new Float32Array(n * 3).fill(1);
  const q = (quats && quats.length >= n * 4) ? quats : null;
  setPointsGeometry(previewPoints, pos, col, siz, q);
  setPointUVAttributes(previewPoints.geometry, {
    uv: new Float32Array(n * 4), uvScale: new Float32Array(n * 4), uvAnim: new Float32Array(n * 4),
    uvTex: new Float32Array(n * 2), uvMode: new Float32Array(n),
  });
}

// 多效果共存预览：普通/加法两组缓冲各画一个 InstancedMesh（加法混合与顺序无关，
// 普通组按时间轴顺序画在其后）。{normal, additive} 都是 {positions, colors, sizes, quats, uv, uvScale, uvAnim, uvTex, uvMode, count}。
export function setPreviewGrouped(groups) {
  const write = (mesh, material, g) => {
    const n = Math.floor((g && g.positions ? g.positions.length : 0) / 3);
    if (n <= 0) {
      setPointsGeometry(mesh, new Float32Array(0), new Float32Array(0), new Float32Array(0));
      material.uniforms.uCamFade.value = [0.0, 0.0];
      return;
    }
    mesh.material = material;
    material.uniforms.uCamFade.value = NEAR_FADE_RANGE.slice();
    setPointsGeometry(mesh, g.positions, g.colors, g.sizes, g.quats);
    setPointUVAttributes(mesh.geometry, {
      uv: (g.uv && g.uv.length >= n * 4) ? g.uv : new Float32Array(n * 4),
      uvScale: (g.uvScale && g.uvScale.length >= n * 4) ? g.uvScale : new Float32Array(n * 4),
      uvAnim: (g.uvAnim && g.uvAnim.length >= n * 4) ? g.uvAnim : new Float32Array(n * 4),
      uvTex: (g.uvTex && g.uvTex.length >= n * 2) ? g.uvTex : new Float32Array(n * 2),
      uvMode: (g.uvMode && g.uvMode.length >= n) ? g.uvMode : new Float32Array(n),
    });
  };
  write(previewPoints, previewNormalMaterial, groups.normal);
  write(previewAdditivePoints, previewAdditiveMaterial, groups.additive);
  updatePreviewRibbon(previewRibbon, groups.normal?.ribbonChunks);
  updatePreviewRibbon(previewAdditiveRibbon, groups.additive?.ribbonChunks);
}

// —— 摄像机可视化更新（每帧） ——
// 同步 widget 增删：新建摄像机建 widget，删除的销毁，所以新建/删除/导入/清空都不用
// 各自单独重建，主循环每帧自动对齐；再按 cameraPoseAt(id, T) 写入姿态并随 fov 更新视锥张角。
// 当前激活的摄像机橙色高亮，其余青色。
const CAM_WIDGET_FRUSTUM_LEN = 2;   // 视锥从机身前端向前延伸的世界单位
const CAM_WIDGET_NEAR_Z = -0.2;     // 机身前端（视锥近端）z
const CAM_WIDGET_NEAR_HW = 0.12;    // 视锥近端半宽
const CAM_WIDGET_NEAR_HH = 0.08;    // 视锥近端半高
const CAM_DEG2RAD = Math.PI / 180;

// widget 朝向计算的复用临时量（避免每帧分配）。
// Group 不是相机：Object3D.lookAt 对非相机对象是「+Z 指向目标」，而 widget 几何体
// （机身前端 + 视锥）沿局部 -Z 延伸，直接调用会让指向完全相反。因此这里改用
// 相机分支的矩阵构造 Matrix4.lookAt(eye=pos, target)：+Z = normalize(pos - target)，
// 即局部 -Z 指向目标，和 PerspectiveCamera.lookAt 完全一致。
const _camLookM = new THREE.Matrix4();
const _camRollQ = new THREE.Quaternion();
const _camEye = new THREE.Vector3();
const _camTgt = new THREE.Vector3();
const _camUp = new THREE.Vector3(0, 1, 0);
const _camZAxis = new THREE.Vector3(0, 0, 1);

function setFrustumVertices(w, fovDeg, aspect) {
  const L = CAM_WIDGET_FRUSTUM_LEN;
  const fh = L * Math.tan(Math.max(1, Math.min(179, fovDeg)) * CAM_DEG2RAD * 0.5);
  const fw = fh * Math.max(aspect || 1, 0.1);
  const nearZ = CAM_WIDGET_NEAR_Z;
  const farZ = nearZ - L;
  const nw = CAM_WIDGET_NEAR_HW, nh = CAM_WIDGET_NEAR_HH;
  // 8 线段（4 侧棱 + 远端取景框），每线段 2 顶点
  const arr = w.frustumGeo.getAttribute('position').array;
  // noinspection JSUnresolvedFunction
  arr.set([
    -nw,  nh, nearZ,  -fw,  fh, farZ,   // 侧棱 n0->f0
     nw,  nh, nearZ,   fw,  fh, farZ,   // 侧棱 n1->f1
     nw, -nh, nearZ,   fw, -fh, farZ,   // 侧棱 n2->f2
    -nw, -nh, nearZ,  -fw, -fh, farZ,   // 侧棱 n3->f3
    -fw,  fh, farZ,    fw,  fh, farZ,   // 远端框 f0->f1
     fw,  fh, farZ,    fw, -fh, farZ,   // 远端框 f1->f2
     fw, -fh, farZ,   -fw, -fh, farZ,   // 远端框 f2->f3
    -fw, -fh, farZ,   -fw,  fh, farZ,   // 远端框 f3->f0
  ]);
  w.frustumGeo.getAttribute('position').needsUpdate = true;
}

export function updateCameraWidgets(T) {
  const seen = new Set();
  for (const cam of state.cameras) {
    seen.add(cam.id);
    let w = cameraWidgetMap[cam.id];
    if (!w) {
      w = buildCameraWidget();
      cameraWidgetMap[cam.id] = w;
    }
    const pose = cameraPoseAt(cam.id, T);
    if (pose) {
      w.group.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      // 让 widget 局部 -Z 指向目标（与相机朝向一致），见 _camLookM 声明处注释。
      _camEye.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      _camTgt.set(pose.target[0], pose.target[1], pose.target[2]);
      _camLookM.lookAt(_camEye, _camTgt, _camUp);
      w.group.quaternion.setFromRotationMatrix(_camLookM);
      // roll：与 applyPose 相同——绕局部 Z 轴翻滚（右乘，lookAt 只决定 pitch/yaw）
      if (pose.roll) {
        _camRollQ.setFromAxisAngle(_camZAxis, pose.roll * CAM_DEG2RAD);
        w.group.quaternion.multiply(_camRollQ);
      }
      setFrustumVertices(w, pose.fov, camera.aspect);
    }
    // 切换到某摄像机（activeCamera）时完全隐藏该摄像机的 widget，避免视角中出现橙色方框
    w.group.visible = state.activeCamera !== cam.id;
  }
  for (const id in cameraWidgetMap) {
    if (!seen.has(id)) {
      removeCameraWidget(cameraWidgetMap[id]);
      delete cameraWidgetMap[id];
    }
  }
}
