// 效果预览：逐层还原成编译用扁平结构，跑与导出同一套 compileEmitter + 常驻运行器（不重实现排布/行为）。
// 发射器的旋转已编进脚本，脚本层按函数对象的变换轨道处理。

import { Quaternion, Vector3 } from 'three';
import { state } from '../state/constants.js';
import { validRenderOptions, enabledRenderOptions } from '../state/particle-render-options.js';
import { createMotionPreview, MAX_TRAIL_VERTICES } from './particle-motion-preview.js';
import { t, tf } from '../i18n/i18n.js';
import { compileEmitter } from '../script/emit-compile.js';
import { emitterParticlesChunk, eulerQuat } from '../script/emitter-preview.js';
import { effVectorAt } from './effect-kf.js';
import { createPreviewRunner } from '../script/preview-runtime.js';
import { EMITTER_COUNT_MAX } from '../script/emitters.js';
import { flatEmitterOf } from './effect-export.js';
import { validateScriptSource, varsToPreview } from './script-layer.js';
import { consoleKey, consolePush } from './script-console.js';
import { hasUvExpressions, textureSizeFactor } from '../objects/uv-eval.js';

// 每层预览点数上限 = 发射器参数上限（所有排布的 count/网格/点阵都钳到这里，见 emitters.js）：
// 合法配置永不被截断；上限只拦脚本层无界 spawn 与手改工程的脏数据。
export const PREVIEW_LAYER_CAP = EMITTER_COUNT_MAX;

/**
 * 一条效果在某个时刻的预览点，按**层混合模式**分成普通/加法两组
 * （多个效果共存时也要按组画，普通和加法不能共用一种材质）。
 * @param {object} effect 效果（effect-model 的形状）
 * @param {{timeMs?:number, layerCap?:number}} [opts] timeMs 不给则用 0
 * @returns {{normal:{positions:Float32Array, colors:Float32Array, sizes:Float32Array, quats:Float32Array, count:number},
 *            additive:{positions:Float32Array, colors:Float32Array, sizes:Float32Array, quats:Float32Array, count:number},
 *            count:number, truncated:boolean, time:number, layers:number, errors:string[], gated?:boolean}}
 */
export function previewEffectGrouped(effect, opts = {}) {
  const time = Math.max(0, opts.timeMs == null ? 0 : Number(opts.timeMs) || 0);
  if (!effect || !Array.isArray(effect.layers)) return emptyAt(time);
  return evalSlotAt(buildSlot(effect, opts.layerCap), effect, time);
}

/**
 * 单效果合并缓冲（旧接口：预览两条路都得能用）。多效果共存请用 previewEffectGrouped。
 */
export function previewEffect(effect, opts = {}) {
  return mergeGrouped(previewEffectGrouped(effect, opts));
}

function emptyGroup() {
  return {
    positions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), quats: new Float32Array(0),
    count: 0,
    uvChunks: [],
    ribbonChunks: [],
  };
}
function emptyAt(time) {
  return {
    normal: emptyGroup(), additive: emptyGroup(), count: 0,
    truncated: false, time, layers: 0, errors: [], layerLights: [],
  };
}

// 分组结果 → 单缓冲旧结构（单效果路径：positions/colors/sizes/quats/count/blend）。
function mergeGrouped(g) {
  const empty = {
    positions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), quats: new Float32Array(0),
    count: 0, truncated: false, time: g.time, layers: 0, errors: [], blend: 'normal',
  };
  if (g.gated) return { ...empty, gated: true };
  const total = g.count;
  const positions = new Float32Array(total * 3);
  const colors = new Float32Array(total * 4);
  const sizes = new Float32Array(total * 3);
  const quats = new Float32Array(total * 4);
  let off = 0;
  for (const src of [g.normal, g.additive]) {
    if (src.count === 0) continue;
    positions.set(src.positions, off * 3);
    colors.set(src.colors, off * 4);
    sizes.set(src.sizes, off * 3);
    quats.set(src.quats, off * 4);
    off += src.count;
  }
  return {
    positions, colors, sizes, quats, count: total, truncated: g.truncated, time: g.time,
    layers: g.layers, errors: g.errors, blend: g.additive.count > 0 ? 'additive' : 'normal',
  };
}

// —— 常驻槽：结构指纹 + 每层一个逐帧运行器 ——

// 结构指纹：层数据 + 效果级轨道（参数/轨道变了或播放头倒退才重建/重跑）
function layerTextureScale(layer) {
  const uv = layer?.uv;
  if (!uv?.texture) return 1;
  const tex = state.textures?.[uv.texture];
  return textureSizeFactor(uv, tex?.width, tex?.height);
}

function structKey(fx) {
  const layers = fx.layers || [];
  return JSON.stringify([fx.id, fx.start, fx.duration, fx.center, fx.tracks, layers, layers.map(layerTextureScale)]);
}

function layerRunners(source, options, motion) {
  let countRunner;
  return {
    runner: createPreviewRunner(source, options),
    // 拖尾按游戏刻采样，不受屏幕刷新率和 process 的分数帧副作用影响。
    historyRunner: motion && createPreviewRunner(source, { ...options, onPrint: undefined }),
    countAt(local) {
      countRunner ??= createPreviewRunner(source, { ...options, onPrint: undefined });
      return countRunner.advanceTo(local).particles.length;
    },
  };
}

/** 一层的编译产物：runner 逐帧推进；编译/解析失败时给 error（预览如实报，不悄悄没点）。 */
function buildLayerEntry(fx, layer, cap, layerIndex) {
  const name = layer.name || '层';
  const bucket = layer.blend === 'additive' ? 'additive' : 'normal';
  // 脚本层带控制台归属键：print 输出与脚本错误都进这条层自己的控制台缓冲
  const conKey = consoleKey(fx.id, layerIndex);
  if (!validRenderOptions(layer.renderOptions)) return { name, bucket, error: name + ' · ' + t('eff.preview.renderOptionsInvalid') };
  // 离体后保留宿主最后一刻的位置、颜色和时间，让 UV 表达式仍取到同一块纹理。
  const captureUvHost = hasUvExpressions(layer.uv) ? (p, point, time) => ({
    i: p.index, t: (fx.start || 0) + time, life: p.life,
    out: { pos: point.map((v, i) => v + (fx.center?.[i] || 0)), color: [...p.color], vel: [...p.vel],
      scale: Array.isArray(p.scale) ? p.scale[0] : p.scale, glow: p.glow, light: p.light, life: p.life },
  }) : null;
  const motion = createMotionPreview(enabledRenderOptions(layer.renderOptions), captureUvHost);
  if (layer.kind === 'script') {
    const src = String(layer.source || '').trim();
    if (!src) {
      const msg = name + '：脚本为空';
      consolePush(conKey, '[error] ' + msg, 'error');
      return { name, bucket, kind: 'script', conKey, error: msg };
    }
    const check = validateScriptSource(src);
    if (!check.ok) {
      const msg = name + '：脚本错误 ' + (check.error || '');
      consolePush(conKey, '[error] ' + msg, 'error');
      return { name, bucket, kind: 'script', conKey, error: msg };
    }
    try {
      // vars 注入暴露变量的 base 值、duration 传效果块时长：预览与导出/播放端读同一组数，
      // 否则脚本层读变量会「未声明变量」报错、this.duration 恒为 0。
      return {
        name, bucket, kind: 'script', layer, conKey, motion, uv: layer.uv || null,
        ...layerRunners(src, {
          seed: layer.seed ?? 0, maxParticles: cap,
          vars: varsToPreview(layer, fx.start),
          st: fx.start,
          duration: Number(fx.duration) > 0 ? Number(fx.duration) : 0,
          onPrint: (line) => consolePush(conKey, line, 'info'),
        }, motion),
      };
    } catch (e) {
      const msg = name + '：脚本运行错误 ' + String(e && e.message ? e.message : e);
      consolePush(conKey, '[error] ' + msg, 'error');
      return { name, bucket, kind: 'script', conKey, error: msg };
    }
  }
  // 缺少原网格时保留引用，提示重新选择，避免发射器画出默认网格。
  if (layer.placement && layer.placement.type === 'mesh') {
    return { name, bucket, kind: 'emitter', error: name + ' · ' + tf('sampling.meshMissing', layer.placement.params?.meshId || 'mesh') };
  }
  const flat = flatEmitterOf(layer, fx);
  const built = compileEmitter(
    // duration 用效果块的真实长度：轨道曲线按 this.time 走，需要它
    { ...flat, duration: Number(fx.duration) > 0 ? Number(fx.duration) : 0 },
    // 关掉的行为（on:false）不参与预览：compileEmitter 也会过滤，但在这里把意图写明
    (layer.behaviors || []).filter(b => b && b.on !== false),
    {
      tracks: layer.tracks || {},
      colorPoints: layer.colorPoints || [],
      pos: layer.pos || [0, 0, 0],
      rot: layer.rot || [0, 0, 0],
      centerTracks: (fx && fx.tracks) || {},
      centerBase: (fx && fx.center) || [0, 0, 0],
    },
  );
  if (!built || !built.ok || !built.source) {
    return { name, bucket, kind: 'emitter', error: name + '：' + ((built && built.reason) || '发射器编译失败') };
  }
  try {
    return {
      name, bucket, kind: 'emitter', motion,
      uv: layer.uv || null,
      ...layerRunners(built.source, { seed: 0, maxParticles: cap, st: fx.start, duration: fx.duration }, motion),
    };
  } catch (e) {
    return { name, bucket, kind: 'emitter', error: name + '：' + String(e && e.message ? e.message : e) };
  }
}

function buildSlot(fx, layerCap, key = structKey(fx)) {
  const cap = Math.max(1, layerCap == null ? PREVIEW_LAYER_CAP : layerCap | 0);
  const entries = [];
  let layers = 0;
  (fx.layers || []).forEach((layer, li) => {
    if (!layer || layer.enabled === false) return;
    layers++;
    entries.push({ ...buildLayerEntry(fx, layer, cap, li), layerIndex: li, textureScale: layerTextureScale(layer) });
  });
  const isStatic = !Object.keys(fx.tracks || {}).length && entries.every(e =>
    e.runner?.isStatic && !e.motion && !hasUvExpressions(e.uv) &&
    (e.kind !== 'script' || !Object.keys(e.layer.tracks || {}).length));
  return { key, isStatic, layers, entries, time: -1, value: null, merged: null, mergedTime: -1 };
}

// 与播放器 reconcileFxStates 顺序相同：视图变换、绕函数中心自转、位置增量。静态中心在合并时加。
function transformScriptChunk(chunk, fx, layer, local, view) {
  const offset = effVectorAt(fx, 'center', local).map((value, i) => value - (fx.center?.[i] ?? 0));
  const rot = effVectorAt(layer, 'rot', local);
  const q = rot.some(Boolean) ? new Quaternion(...eulerQuat(...rot, layer.spinSpace ?? 'local')) : null;
  if (!q && !offset.some(Boolean) && view.scale === 1 && !view.offset.some(Boolean)) return;
  const point = new Vector3();
  for (let i = 0; i < chunk.count; i++) {
    const at = i * 3;
    point.fromArray(chunk.positions, at).multiplyScalar(view.scale);
    point.x += view.offset[0]; point.y += view.offset[1]; point.z += view.offset[2];
    if (q) point.applyQuaternion(q);
    chunk.positions[at] = point.x + offset[0];
    chunk.positions[at + 1] = point.y + offset[1];
    chunk.positions[at + 2] = point.z + offset[2];
    chunk.sizes[at] *= view.scale;
    chunk.sizes[at + 1] *= view.scale;
  }
}

function sampleLayer(entry, runner, fx, local) {
  const r = runner.advanceTo(local);
  const chunk = emitterParticlesChunk(r.particles, entry.kind === 'script');
  if (entry.kind === 'script') transformScriptChunk(chunk, fx, entry.layer, local, r.view);
  if (entry.textureScale !== 1) for (let i = 0; i < chunk.count; i++) {
    chunk.sizes[i * 3] *= entry.textureScale;
    chunk.sizes[i * 3 + 1] *= entry.textureScale;
  }
  return { r, chunk };
}

/** 把槽推进到精确时刻并组装结果（时间开关与播放端同一套规则）。 */
function evalSlotAt(slot, fx, timeMs, solo = null) {
  const time = Math.max(0, Number(timeMs) || 0);
  // 效果块的时间开关：播放端按函数对象的 st/duration 决定可见性（局部时间 = t − st），
  // 预览必须用同一套规则——否则「把起始拖到 1500ms」在预览里毫无变化，而游戏里前 1.5 秒是空的。
  const start = Number(fx.start) || 0;
  const local = time - start;
  const duration = Number(fx.duration) || 0;
  const ended = duration > 0 && local >= duration;
  if (local < 0 || (ended && !slot.entries.some(e => e.motion?.linger > local - duration))) {
    return { ...emptyAt(time), gated: true };
  }
  const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
  const chunks = { normal: [], additive: [] };
  const uvChunks = { normal: [], additive: [] };
  const ribbonChunks = { normal: [], additive: [] };
  const out = emptyAt(time);
  let remainingVertices = MAX_TRAIL_VERTICES;
  out.layers = solo ? 1 : slot.layers;
  for (const entry of slot.entries) {
    if (solo && fx.layers[entry.layerIndex] !== solo) continue;
    if (ended && !(entry.motion?.linger > local - duration)) continue;
    if (entry.error) { out.errors.push(entry.error); continue; }
    let r, chunk;
    try {
      entry.motion?.sampleUntil(local, start, duration, at => sampleLayer(entry, entry.historyRunner, fx, at));
      if (ended) {
        r = { particles: [], truncated: false };
        chunk = { count: 0 };
      } else {
        ({ r, chunk } = sampleLayer(entry, entry.runner, fx, local));
      }
    }
    catch (e) {
      const msg = entry.name + '：' + String(e && e.message ? e.message : e);
      // 运行期错误进该层控制台（相邻同文本合并计数，不会每帧堆一条）
      if (entry.conKey) consolePush(entry.conKey, '[error] ' + msg, 'error');
      out.errors.push(msg);
      continue;
    }
    if (r.truncated) { out.truncated = true; out.errors.push(entry.name + '：点数超过预览上限，已截断'); }
    const ribbon = entry.motion?.draw(r.particles, chunk, local, center, duration, remainingVertices);
    if (ribbon) {
      ribbon.uv = entry.uv;
      if (ribbon.widths.length) ribbonChunks[entry.bucket].push(ribbon);
      remainingVertices -= ribbon.widths.length;
      if (ribbon.truncated) {
        out.truncated = true;
        out.errors.push(entry.name + ' · ' + t('eff.preview.ribbonLimit'));
      }
    }
    if (chunk.count > 0) {
      const i = r.particles.findIndex((p, index) => p.lightShape?.length === 7 && p.light > 0 &&
        Math.fround(p.lightIntensity ?? 1) > 0 && chunk.colors[index * 4 + 3] > 0 &&
        (chunk.sizes[index * 3] !== 0 || chunk.sizes[index * 3 + 1] !== 0));
      if (i >= 0) {
        out.layerLights[entry.layerIndex] = {
          position: center.map((offset, axis) => chunk.positions[i * 3 + axis] + offset),
          shape: r.particles[i].lightShape,
        };
      }
      chunks[entry.bucket].push(chunk);
      const uvChunk = { count: chunk.count, uv: entry.uv || null };
      if (hasUvExpressions(entry.uv)) uvChunk.particles = r.particles;
      uvChunks[entry.bucket].push(uvChunk);
    }
  }

  for (const bucket of ['normal', 'additive']) {
    const list = chunks[bucket];
    const total = list.reduce((n, c) => n + c.count, 0);
    const g = emptyGroup();
    g.count = total;
    g.uvChunks = uvChunks[bucket];
    g.ribbonChunks = ribbonChunks[bucket];
    if (list.length === 1) {
      const c = list[0];
      if (center[0] || center[1] || center[2]) {
        for (let i = 0; i < c.positions.length; i += 3) {
          c.positions[i] += center[0];
          c.positions[i + 1] += center[1];
          c.positions[i + 2] += center[2];
        }
      }
      Object.assign(g, c);
    } else if (total > 0) {
      g.positions = new Float32Array(total * 3);
      g.colors = new Float32Array(total * 4);
      g.sizes = new Float32Array(total * 3);
      g.quats = new Float32Array(total * 4);
      let off = 0;
      for (const c of list) {
        g.positions.set(c.positions.subarray(0, c.count * 3), off * 3);
        // 效果中心（静态整体位移）：导出时映射成函数对象的 center，预览必须同款
        for (let i = 0; i < c.count; i++) {
          g.positions[off * 3 + i * 3] += center[0];
          g.positions[off * 3 + i * 3 + 1] += center[1];
          g.positions[off * 3 + i * 3 + 2] += center[2];
        }
        // 颜色/大小缺失时给中性值：预览不该因为某个层没给颜色就整片变黑
        if (c.colors) g.colors.set(c.colors.subarray(0, c.count * 4), off * 4);
        else g.colors.fill(1, off * 4, (off + c.count) * 4);
        if (c.sizes) g.sizes.set(c.sizes.subarray(0, c.count * 3), off * 3);
        else g.sizes.fill(1, off * 3, (off + c.count) * 3);
        if (c.quats) g.quats.set(c.quats.subarray(0, c.count * 4), off * 4);
        else { for (let i = 0; i < c.count; i++) g.quats[(off + i) * 4 + 3] = 1; }
        off += c.count;
      }
    }
    out[bucket] = g;
  }
  out.count = out.normal.count + out.additive.count;
  return out;
}

// 用效果对象做弱键，避免大工程超过固定槽数后每帧逐个淘汰再编译。
let liveMap = new WeakMap();

function previewSlot(effect) {
  const key = structKey(effect);
  let slot = liveMap.get(effect);
  if (!slot || slot.key !== key) {
    slot = buildSlot(effect, undefined, key);
    liveMap.set(effect, slot);
  }
  return slot;
}

// 只有 UV 表达式读取 this.count 时才回看其它层，不移动正在绘制的运行器。
export function uvSceneCountAt(project, time) {
  let total = project.particles.length;
  for (const fx of project.effects || []) {
    const local = time - (fx.start || 0);
    if (local < 0 || (fx.duration > 0 && local >= fx.duration)) continue;
    const slot = previewSlot(fx);
    if (slot.time === time && slot.value && !slot.solo) { total += slot.value.count; continue; }
    for (const entry of slot.entries) {
      if (entry.countAt) total += entry.countAt(local);
    }
  }
  return total;
}

/** 带缓存的精确时刻分组预览（多效果共存路径用；播放时一帧一帧推进，跑满帧）。 */
export function previewEffectGroupedCached(effect, timeMs, solo = null) {
  if (!effect) return null;
  const t = Math.max(0, Number(timeMs) || 0);
  const slot = previewSlot(effect);
  // 同一时刻（暂停/未动）→ 同一个对象（调用方可比引用，不重复跑）
  if (slot.solo !== solo) {
    slot.value = slot.staticValue = slot.merged = null;
    slot.mergedTime = -1;
    slot.solo = solo;
  }
  if (slot.time === t && slot.value) return slot.value;
  const local = t - (effect.start || 0);
  const visible = local >= 0 && (!(effect.duration > 0) || local < effect.duration);
  const value = slot.isStatic && visible && slot.staticValue
    ? { ...slot.staticValue, time: t } : evalSlotAt(slot, effect, t, solo);
  if (slot.isStatic && visible) slot.staticValue = value;
  slot.value = value;
  slot.time = t;
  return value;
}

/** 带缓存的合并预览（单效果路径用；返回 positions/colors/sizes/quats/count/blend 旧结构）。 */
export function previewEffectCached(effect, timeMs) {
  if (!effect) return null;
  const g = previewEffectGroupedCached(effect, timeMs);
  if (!g) return null;
  const slot = liveMap.get(effect);
  if (slot && slot.mergedTime === slot.time) return slot.merged;
  const merged = mergeGrouped(g);
  if (slot) { slot.merged = merged; slot.mergedTime = slot.time; }
  return merged;
}

/** 预览缓存键：层数据 + 效果级轨道 + 精确时刻（参数/轨道变了或时刻变了就重算）。 */
export function previewEffectKey(effect, timeMs) {
  if (!effect) return 'none';
  return JSON.stringify([effect.id, effect.start, effect.duration, effect.center, effect.tracks, effect.layers || [], Math.max(0, Number(timeMs) || 0)]);
}

/** 测速/调试用：清掉常驻槽（改了预览上限之类的全局量之后调用） */
export function clearEffectPreviewCache() {
  liveMap = new WeakMap();
}
