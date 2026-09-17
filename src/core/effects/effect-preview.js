// 效果预览：把「导出后会是什么样」算出来给视口用。
//
// 与 `emitter-preview.js` 的分工：那边只管**一个发射器**，这边负责**一条效果的多层合成**——
// 逐层用 `flatEmitterOf` 还原成编译用的扁平形状、跑同一个程序（compileEmitter + 常驻运行时），
// 再把各层的点合到一份缓冲区里。**不在这里重新实现排布或行为**：两份公式迟早会漂，
// 漂了之后预览会一本正经地骗人（这条原则见 emitter-preview.js 的文件头）。
//
// 求值模型（第 67 轮改）：
// - 时刻是**精确毫秒**，不再量化到 50ms 桶——旧实现每 0.05s 才换一帧，关键帧曲线看着是
//   一格一格跳的；现在播放/拖时间轴逐帧推进（createPreviewRunner 的增量模型），跑满帧。
// - 每个效果一条**常驻槽**（按结构指纹复用）：结构没变、时刻前进就只推增量；时刻倒退
//   （往回拖播放头）或结构变化就重建。同一时刻直接复用上一帧结果对象。
// - 时间门控（局部时间 = t − start，超出 duration 不显示）与混合分组不变。
//
// 输入：
// - layer.tracks（属性关键帧轨道）与 layer.colorPoints（场景上色点）——两者都**编译进脚本**，
//   预览跑的仍然是导出的同一段程序；
// - effect.center + layer.offset：center 映射成函数对象 center（这里做编辑器侧的静态中心偏移），
//   layer.offset（含静态基值与 offset.* 轨道）编译进位移伪行为，由脚本算，不能在这里重复加。

import { compileEmitter } from '../script/emit-compile.js';
import { emitterParticlesChunk, MAX_EMITTER_PREVIEW_MOVING } from '../script/emitter-preview.js';
import { createPreviewRunner } from '../script/preview-runtime.js';
import { flatEmitterOf } from './effect-export.js';
import { validateScriptSource } from './script-layer.js';
import { PARTICLE_SIZE_FACTOR } from '../constants.js';

// 每层预览点数上限（跑的是解释器，比烘焙路径慢得多）
export const PREVIEW_LAYER_CAP = 4000;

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

// —— 空结果与分组合并 ——

function emptyGroup() {
  return {
    positions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), quats: new Float32Array(0),
    count: 0,
  };
}
function emptyAt(time) {
  return {
    normal: emptyGroup(), additive: emptyGroup(), count: 0,
    truncated: false, time, layers: 0, errors: [],
  };
}

// 分组结果 → 单缓冲旧形状（单效果路径：positions/colors/sizes/quats/count/blend）。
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

// 脚本层运行时粒子 → 视口缓冲区的同形转换（字段名与 newPreviewParticle 一致）
function scriptChunk(particles) {
  const n = particles.length;
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 4);
  const sizes = new Float32Array(n * 3);
  const quats = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = particles[i];
    const pos = p.pos || [0, 0, 0];
    positions.set(pos, i * 3);
    const c = p.color || [1, 1, 1, 1];
    colors[i * 4] = c[0]; colors[i * 4 + 1] = c[1]; colors[i * 4 + 2] = c[2]; colors[i * 4 + 3] = c[3];
    // sizes = (宽, 高, 广告牌标志)；尺寸与发射器预览同源乘 PARTICLE_SIZE_FACTOR。
    const s = (Number(p.scale) || 1) * PARTICLE_SIZE_FACTOR;
    sizes[i * 3] = s; sizes[i * 3 + 1] = s; sizes[i * 3 + 2] = p.billboard === false ? 0 : 1;
    quats[i * 4 + 3] = 1;   // 脚本层粒子朝向暂不跟随 rotation（脚本层自转靠 billboard=false 走旧线）
  }
  return { positions, colors, sizes, quats, count: n };
}

// —— 常驻槽：结构指纹 + 每层一个增量运行时 ——

// 结构指纹：层数据 + 效果级轨道（参数/轨道变了或播放头倒退才重建/重跑）
function structKey(fx) {
  return JSON.stringify([fx.id, fx.start, fx.duration, fx.center, fx.tracks, fx.layers || []]);
}

/** 一层的编译产物：runner 跨帧推进；编译/解析失败时给 error（预览如实报，不静默没点）。 */
function buildLayerEntry(fx, layer, cap) {
  const name = layer.name || '层';
  const bucket = layer.blend === 'additive' ? 'additive' : 'normal';
  if (layer.kind === 'script') {
    const src = String(layer.source || '').trim();
    if (!src) return { name, bucket, kind: 'script', error: name + '：脚本为空' };
    const check = validateScriptSource(src);
    if (!check.ok) return { name, bucket, kind: 'script', error: name + '：脚本错误 ' + (check.error || '') };
    try {
      return { name, bucket, kind: 'script', runner: createPreviewRunner(src, { seed: 0, maxParticles: cap }) };
    } catch (e) {
      return { name, bucket, kind: 'script', error: name + '：脚本运行错误 ' + String(e && e.message ? e.message : e) };
    }
  }
  // mesh 排布还没实现：**必须在预览里显式报错**，不能交给 compileEmitter——
  // `coerceEmitter` 对不认识的排布会回退成 'grid'，那样预览会一本正经地画出一个网格，
  // 而导出侧是明确报错的（两边不一致比没有预览更糟）。
  if (layer.placement && layer.placement.type === 'mesh') {
    return { name, bucket, kind: 'emitter', error: name + '：mesh 排布暂不支持预览（导出也会报错）' };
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
      rot: layer.rot || [0, 0, 0],
      offset: layer.offset || [0, 0, 0],
      centerTracks: (fx && fx.tracks) || {},
      centerBase: (fx && fx.center) || [0, 0, 0],
    },
  );
  if (!built || !built.ok || !built.source) {
    return { name, bucket, kind: 'emitter', error: name + '：' + ((built && built.reason) || '发射器编译失败') };
  }
  try {
    return {
      name, bucket, kind: 'emitter',
      runner: createPreviewRunner(built.source, { seed: 0, maxParticles: Math.min(cap, MAX_EMITTER_PREVIEW_MOVING) }),
    };
  } catch (e) {
    return { name, bucket, kind: 'emitter', error: name + '：' + String(e && e.message ? e.message : e) };
  }
}

function buildSlot(fx, layerCap) {
  const cap = Math.max(1, layerCap == null ? PREVIEW_LAYER_CAP : layerCap | 0);
  const entries = [];
  let layers = 0;
  for (const layer of fx.layers || []) {
    if (!layer || layer.enabled === false) continue;
    layers++;
    entries.push(buildLayerEntry(fx, layer, cap));
  }
  return { key: structKey(fx), layers, entries, time: -1, value: null, merged: null, mergedTime: -1 };
}

/** 把槽推进到精确时刻并组装结果（时间门控与播放端同一套规则）。 */
function evalSlotAt(slot, fx, timeMs) {
  const time = Math.max(0, Number(timeMs) || 0);
  // 效果块的时间门控：播放端按函数对象的 st/duration 决定可见性（局部时间 = t − st），
  // 预览必须用同一套规则——否则「把起始拖到 1500ms」在预览里毫无变化，而游戏里前 1.5 秒是空的。
  const start = Number(fx.start) || 0;
  const local = time - start;
  if (local < 0 || (Number(fx.duration) > 0 && local > Number(fx.duration))) {
    return { ...emptyAt(time), gated: true };
  }
  const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
  const chunks = { normal: [], additive: [] };
  const out = emptyAt(time);
  out.layers = slot.layers;
  for (const entry of slot.entries) {
    if (entry.error) { out.errors.push(entry.error); continue; }
    let r;
    try { r = entry.runner.advanceTo(local); }
    catch (e) {
      out.errors.push(entry.name + '：' + String(e && e.message ? e.message : e));
      continue;
    }
    if (r.truncated) out.truncated = true;
    const chunk = entry.kind === 'script' ? scriptChunk(r.particles) : emitterParticlesChunk(r.particles);
    if (chunk.count > 0) chunks[entry.bucket].push(chunk);
  }

  for (const bucket of ['normal', 'additive']) {
    const list = chunks[bucket];
    const total = list.reduce((n, c) => n + c.count, 0);
    const g = emptyGroup();
    g.count = total;
    if (total > 0) {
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

// 每个效果一条常驻槽（多个效果共存时各存各的），上限 24 条防无界增长。
const liveMap = new Map();

/** 带缓存的**精确时刻**分组预览（多效果共存路径用；播放时逐帧增量推进，跑满帧）。 */
export function previewEffectGroupedCached(effect, timeMs) {
  if (!effect) return null;
  const t = Math.max(0, Number(timeMs) || 0);
  const key = structKey(effect);
  let slot = liveMap.get(effect.id);
  if (!slot || slot.key !== key) {
    slot = buildSlot(effect);
    liveMap.set(effect.id, slot);
    if (liveMap.size > 24) liveMap.delete(liveMap.keys().next().value);
  }
  // 同一时刻（暂停/未动）→ 同一个对象（调用方可比引用，不重复跑）
  if (slot.time === t && slot.value) return slot.value;
  const value = evalSlotAt(slot, effect, t);
  slot.value = value;
  slot.time = t;
  return value;
}

/** 带缓存的合并预览（单效果路径用；返回 positions/colors/sizes/quats/count/blend 旧形状）。 */
export function previewEffectCached(effect, timeMs) {
  if (!effect) return null;
  const g = previewEffectGroupedCached(effect, timeMs);
  if (!g) return null;
  const slot = liveMap.get(effect.id);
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
  liveMap.clear();
}