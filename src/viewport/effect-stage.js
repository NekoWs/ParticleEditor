// 逐层求值后直接填充实例属性。拾取与绘制共用同一帧的点序和坐标。
import * as THREE from 'three';
import { getSoloLayer } from '../state/solo-layer.js';
import { state } from '../state/constants.js';
import { maxMs } from '../objects/animation-eval.js';
import { evalUVInto } from '../objects/uv-eval.js';
import { normalizeUV } from '../ui/texture-editor.js';
import { clearEffectPreviewCache, previewEffectGroupedCached, uvSceneCountAt } from '../effects/effect-preview.js';
import { makeParticleQuadGeometry, previewPoints, previewAdditivePoints, previewNormalMaterial, previewAdditiveMaterial,
  previewRibbon, previewAdditiveRibbon, texAtlasMap, selectedLightGuide, setColorPointMarkers, setEffectPickPoints,
  setColorPointPickEntries } from './scene.js';
import { computeParticleUVFrom, ribbonTextureSampler, UV_EVAL, UVOUT, NEAR_FADE_RANGE } from './render.js';
import { updatePreviewRibbon } from './ribbon-preview.js';

const ATTRIBUTES = [
  ['aPosition', 'positions', 3], ['aColor', 'colors', 4], ['aSize', 'sizes', 3], ['aQuat', 'quats', 4],
  ['aUV', 'uv', 4], ['aUVScale', 'uvScale', 4], ['aUVAnim', 'uvAnim', 4], ['aUVTex', 'uvTex', 2], ['aUVMode', 'uvMode', 1],
];

function prepareGroup(mesh, material, parts, count) {
  mesh.count = count;
  mesh.material = material;
  material.uniforms.uCamFade.value = NEAR_FADE_RANGE;
  let geo = mesh.geometry;
  const capacity = geo.userData.stageCapacity;
  if (capacity == null || capacity < count || (capacity > 8192 && count < capacity / 4)) {
    const size = count ? 2 ** Math.ceil(Math.log2(count)) : 0;
    geo.dispose();
    geo = mesh.geometry = makeParticleQuadGeometry();
    geo.userData.stageCapacity = size;
    for (const [name, , width] of ATTRIBUTES) {
      geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(size * width), width)
        .setUsage(THREE.DynamicDrawUsage));
    }
  }
  const group = { count, uvChunks: [], ribbonChunks: [] };
  for (const part of parts) {
    group.uvChunks.push(...part.uvChunks);
    group.ribbonChunks.push(...part.ribbonChunks);
  }
  const textured = group.uvChunks.some(c => c.uv?.texture);
  for (const [name, key, width] of ATTRIBUTES) {
    const attr = geo.getAttribute(name);
    const target = group[key] = attr.array.subarray(0, count * width);
    if (name.startsWith('aUV')) {
      if (!textured && !(geo.userData.textured && name === 'aUVMode')) continue;
      if (name === 'aUVMode') attr.array.fill(0);
    } else {
      let offset = 0;
      for (const part of parts) {
        if (!part.count) continue;
        if (part[key].length !== part.count * width) throw new RangeError('Invalid preview attribute ' + name);
        target.set(part[key], offset);
        offset += part.count * width;
      }
    }
    attr.clearUpdateRanges();
    // 空帧也要提交从有贴图到无贴图的模式切换，下一帧可能复用这块显存。
    if (count || (name === 'aUVMode' && attr.array.length)) {
      attr.addUpdateRange(0, name === 'aUVMode' ? attr.array.length : target.length);
      attr.needsUpdate = true;
    }
  }
  geo.userData.textured = textured;
  return group;
}

let project, previous, pickPositions = new Float32Array(), pickIds = [];

export function refreshEffectPreview() {
  if (state.projectFile !== project) {
    clearEffectPreviewCache();
    project = state.projectFile;
    previous = null;
    pickPositions = new Float32Array();
    pickIds = [];
  }
  const solo = getSoloLayer(state);
  const frames = [];
  let selectedLight = null;
  for (const fx of state.effects || []) {
    if (!Array.isArray(fx?.layers)) continue;
    if (solo && !fx.layers.includes(solo)) continue;
    const frame = previewEffectGroupedCached(fx, state.time, solo);
    if (frame.gated) continue;
    if (fx.id === state.selectedEffectId) selectedLight = frame.layerLights[state.selectedLayerIndex];
    frames.push({ fx, frame });
  }
  selectedLightGuide.update(selectedLight);
  // 同一时刻或纯静态场景直接复用已上传的属性。翻页贴图在暂停时仍跟随实时时钟。
  if (previous && previous.atlas === texAtlasMap && previous.frames.length === frames.length &&
      previous.particles === state.particles.length && previous.duration === maxMs() &&
      previous.normalGeo === previewPoints.geometry && previous.additiveGeo === previewAdditivePoints.geometry &&
      frames.every(({ frame }, i) => previous.frames[i].frame.normal === frame.normal &&
        previous.frames[i].frame.additive === frame.additive)) {
    if (previous.markers.length) setColorPointMarkers(previous.markers);
    return previous.result;
  }

  const normal = [], additive = [], errors = [], markers = [], entries = [];
  let normalCount = 0, additiveCount = 0, layers = 0;
  for (const { fx, frame } of frames) {
    normal.push(frame.normal);
    additive.push(frame.additive);
    normalCount += frame.normal.count;
    additiveCount += frame.additive.count;
    errors.push(...frame.errors);
    layers += frame.layers;
    const center = fx.center || [0, 0, 0];
    fx.layers.forEach((layer, layerIndex) => {
      if (!layer || layer.enabled === false || (solo && layer !== solo)) return;
      layer.colorPoints?.forEach((cp, cpIndex) => {
        const world = cp.pos.map((x, axis) => x + center[axis]);
        markers.push({ ...cp, pos: world });
        entries.push({ effectId: fx.id, layerIndex, cpIndex, world, pos: cp.pos });
      });
    });
  }
  const count = normalCount + additiveCount;
  const result = { count, errors, layers,
    normal: prepareGroup(previewPoints, previewNormalMaterial, normal, normalCount),
    additive: prepareGroup(previewAdditivePoints, previewAdditiveMaterial, additive, additiveCount) };
  // 独显只改变可见层，公式仍按整部动画的粒子数求值。
  const needsCount = solo && frames.some(({ frame }) => [frame.normal, frame.additive].some(group =>
    group.uvChunks.some(chunk => chunk.particles) || group.ribbonChunks.some(chunk => chunk.uv?.texture)));
  const particleCount = needsCount ? uvSceneCountAt(state, state.time) : count + state.particles.length;
  let animated = false;
  let offset = 0;
  pickIds.length = count;
  for (const bucket of ['normal', 'additive']) {
    const group = result[bucket];
    animated ||= group.uvChunks.some(c => c.uv?.texture && c.uv.mode === 'animated');
    effectUVArrays(group, particleCount);
    for (const { fx, frame } of frames) {
      const end = offset + frame[bucket].count;
      pickIds.fill(fx.id, offset, end);
      offset = end;
    }
  }
  updatePreviewRibbon(previewRibbon, result.normal.ribbonChunks);
  updatePreviewRibbon(previewAdditiveRibbon, result.additive.ribbonChunks);
  setColorPointPickEntries(entries);
  setColorPointMarkers(markers);
  if (normalCount && additiveCount) {
    if (pickPositions.length !== count * 3) pickPositions = new Float32Array(count * 3);
    pickPositions.set(result.normal.positions);
    pickPositions.set(result.additive.positions, normalCount * 3);
    setEffectPickPoints(pickPositions, pickIds);
  } else {
    setEffectPickPoints((normalCount ? result.normal : result.additive).positions, pickIds);
  }
  previous = animated || needsCount ? null : { frames, result, markers, atlas: texAtlasMap, particles: state.particles.length,
    duration: maxMs(), normalGeo: previewPoints.geometry, additiveGeo: previewAdditivePoints.geometry };
  return result;
}

// 每个效果层的预览点贴图采样参数：没贴图/没 atlas 条目时全 0（mode 0 = 无贴图）。
function effectUVArrays(group, particleCount) {
  const { uv, uvScale, uvAnim, uvTex, uvMode } = group;
  let off = 0;
  for (const ch of group.uvChunks || []) {
    const raw = ch.uv?.texture ? normalizeUV(ch.uv) : null;
    const tex = raw && raw.texture ? texAtlasMap[raw.texture] : null;
    if (tex) {
      for (let i = 0; i < ch.count; i++) {
        const j = off + i, j4 = j * 4;
        const host = ch.particles?.[i];
        const ctx = host && {
          i: host.index, n: particleCount, t: state.time, dt: 0, duration: maxMs(), life: host.life,
          out: { pos: Array.from(group.positions.subarray(j * 3, j * 3 + 3)), color: host.color,
            vel: host.vel, scale: Array.isArray(host.scale) ? host.scale[0] : host.scale, glow: host.glow, light: host.light, life: host.life },
        };
        if (host || i === 0) {
          evalUVInto(raw, ctx, UV_EVAL);
          computeParticleUVFrom(raw, tex, UV_EVAL, UVOUT);
        }
        uv[j4] = UVOUT.au0; uv[j4 + 1] = UVOUT.av0; uv[j4 + 2] = UVOUT.au1; uv[j4 + 3] = UVOUT.av1;
        uvScale[j4] = UVOUT.sx; uvScale[j4 + 1] = UVOUT.sy; uvScale[j4 + 2] = UVOUT.sw; uvScale[j4 + 3] = UVOUT.sh;
        uvAnim[j4] = UVOUT.stepx; uvAnim[j4 + 1] = UVOUT.stepy; uvAnim[j4 + 2] = UVOUT.fps; uvAnim[j4 + 3] = UVOUT.maxFrame;
        uvTex[j * 2] = UVOUT.tw; uvTex[j * 2 + 1] = UVOUT.th;
        uvMode[j] = UVOUT.mode;
      }
    }
    off += ch.count;
  }
  const counts = new Map([[state.time, particleCount]]);
  const ribbonChunks = (group.ribbonChunks || []).map(chunk => {
    if (!chunk.uv?.texture) return chunk;
    const raw = normalizeUV(chunk.uv), tex = texAtlasMap[raw.texture];
    if (!tex) return chunk;
    let shared;
    return { ...chunk, textureFor({ uvHost }) {
      if (!uvHost) return shared ??= ribbonTextureSampler(raw, tex, null);
      return ribbonTextureSampler(raw, tex, { ...uvHost, dt: 0, duration: maxMs(), get n() {
        if (!counts.has(uvHost.t)) counts.set(uvHost.t, uvSceneCountAt(state, uvHost.t));
        return counts.get(uvHost.t);
      } });
    } };
  });
  group.ribbonChunks = ribbonChunks;
}
