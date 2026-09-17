// 效果预览：把「导出后会是什么样」算出来给视口用。
//
// 与 `emitter-preview.js` 的分工：那边只管**一个发射器**，这边负责**一条效果的多层合成**——
// 逐层用 `flatEmitterOf` 还原成编译用的扁平形状、跑同一个程序（`evalEmitterPreview`），
// 再把各层的点合到一份缓冲区里。**不在这里重新实现排布或行为**：两份公式迟早会漂，
// 漂了之后预览会一本正经地骗人（这条原则见 emitter-preview.js 的文件头）。
//
// 第三轮重构新增的输入：
// - layer.tracks（属性关键帧轨道）与 layer.colorPoints（场景上色点）——两者都**编译进脚本**，
//   预览跑的仍然是导出的同一段程序；
// - effect.center + layer.offset：编译进位移伪行为/函数对象 center，这里只做**编辑器侧的
//   静态中心偏移**（offset 的动态部分由脚本算，不能在这里重复加）。

import { evalEmitterPreview, quantizePreviewTime } from '../script/emitter-preview.js';
import { flatEmitterOf } from './effect-export.js';
import { runProgramPreview } from '../script/preview-runtime.js';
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
  const time = quantizePreviewTime(opts.timeMs == null ? 0 : opts.timeMs);
  const cap = Math.max(1, opts.layerCap == null ? PREVIEW_LAYER_CAP : opts.layerCap | 0);
  const emptyGroup = () => ({
    positions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), quats: new Float32Array(0),
    count: 0,
  });
  const empty = () => ({
    normal: emptyGroup(), additive: emptyGroup(), count: 0,
    truncated: false, time, layers: 0, errors: [],
  });
  if (!effect || !Array.isArray(effect.layers)) return empty();

  // 效果块的时间门控：播放端按函数对象的 st/duration 决定可见性（局部时间 = t − st），
  // 预览必须用同一套规则——否则「把起始拖到 1500ms」在预览里毫无变化，而游戏里前 1.5 秒是空的。
  const start = Number(effect.start) || 0;
  const local = time - start;
  if (local < 0 || (Number(effect.duration) > 0 && local > Number(effect.duration))) {
    return { ...empty(), gated: true };
  }
  const center = Array.isArray(effect.center) ? effect.center : [0, 0, 0];

  const groups = { normal: [], additive: [] };
  const errors = [];
  let truncated = false;
  let layers = 0;
  for (const layer of effect.layers) {
    if (!layer || layer.enabled === false) continue;
    const bucket = layer.blend === 'additive' ? 'additive' : 'normal';
    // 脚本层（阶段 4 接回）：用同一个运行时真跑（runProgramPreview），跑不动就如实报错
    if (layer.kind === 'script') {
      layers++;
      const src = String(layer.source || '').trim();
      if (!src) { errors.push((layer.name || '层') + '：脚本为空'); continue; }
      const check = validateScriptSource(src);
      if (!check.ok) { errors.push((layer.name || '层') + '：脚本错误 ' + (check.error || '')); continue; }
      try {
        const r = runProgramPreview(src, { seed: 0, timeMs: local, maxParticles: cap });
        if (r.particles.length > 0) groups[bucket].push(scriptChunk(r.particles));
        if (r.truncated) truncated = true;
      } catch (e) {
        errors.push((layer.name || '层') + '：脚本运行错误 ' + String(e && e.message ? e.message : e));
      }
      continue;
    }
    // mesh 排布还没实现：**必须在预览里显式报错**，不能交给 compileEmitter——
    // `coerceEmitter` 对不认识的排布会回退成 'grid'，那样预览会一本正经地画出一个网格，
    // 而导出侧是明确报错的（两边不一致比没有预览更糟）。
    if (layer.placement && layer.placement.type === 'mesh') {
      errors.push((layer.name || '层') + '：mesh 排布暂不支持预览（导出也会报错）');
      continue;
    }
    layers++;
    // 层的发射参数 + 排布参数 → 编译链认的扁平形状；duration 用效果块的真实长度（轨道曲线按 this.time 走）。
    const flat = flatEmitterOf(layer, effect);
    // 关掉的行为（on:false）不参与预览：compileEmitter 也会过滤，但在这里把意图写明，
    // 缓存键靠 layer.behaviors 的 JSON，改动同样会失效。
    const r = evalEmitterPreview({
      emitter: flat,
      behaviors: (layer.behaviors || []).filter(b => b && b.on !== false),
      tracks: layer.tracks || {},
      colorPoints: layer.colorPoints || [],
      rot: layer.rot || [0, 0, 0],
      centerTracks: (effect && effect.tracks) || {},
      centerBase: (effect && effect.center) || [0, 0, 0],
    }, { timeMs: local, maxParticles: cap });
    if (!r) continue;
    if (r.error) { errors.push((layer.name || '层') + '：' + r.error); continue; }
    if (r.count > 0) groups[bucket].push(r);
    if (r.truncated) truncated = true;
  }

  const out = { ...empty(), truncated, layers, errors };
  for (const bucket of ['normal', 'additive']) {
    const chunks = groups[bucket];
    const total = chunks.reduce((n, c) => n + c.count, 0);
    const g = emptyGroup();
    g.count = total;
    if (total > 0) {
      g.positions = new Float32Array(total * 3);
      g.colors = new Float32Array(total * 4);
      g.sizes = new Float32Array(total * 3);
      g.quats = new Float32Array(total * 4);
      let off = 0;
      for (const c of chunks) {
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

/**
 * 单效果合并缓冲（旧接口：预览两条路都得能用）。多效果共存请用 previewEffectGrouped。
 */
export function previewEffect(effect, opts = {}) {
  return mergeGrouped(previewEffectGrouped(effect, opts));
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

/** 预览缓存键：层数据 + 效果级轨道 + 量化后的时刻（参数/轨道变了或播放头跨过 50ms 才重跑）。
 *  effect.tracks 必须进键：面板 ◆ 建轨/删轨只写 tracks、不碰 center，不进键会在同一 50ms 桶内命中旧缓存。 */
export function previewEffectKey(effect, timeMs) {
  if (!effect) return 'none';
  return JSON.stringify([effect.id, effect.start, effect.duration, effect.center, effect.tracks, effect.layers || [], quantizePreviewTime(timeMs)]);
}

// 每个效果一条缓存槽（多个效果共存时各存各的），上限 24 条防无界增长。
const cacheMap = new Map();

/** 带缓存的分组预览（多效果共存路径用）。命中缓存时返回**同一个对象**，调用方可以直接比较引用。 */
export function previewEffectGroupedCached(effect, timeMs) {
  if (!effect) return null;
  const key = previewEffectKey(effect, timeMs);
  const hit = cacheMap.get(effect.id);
  if (hit && hit.key === key) return hit.value;
  const value = previewEffectGrouped(effect, { timeMs });
  cacheMap.set(effect.id, { key, value });
  if (cacheMap.size > 24) cacheMap.delete(cacheMap.keys().next().value);
  return value;
}

/** 带缓存的合并预览（单效果路径用；返回 positions/colors/sizes/quats/count/blend 旧形状）。 */
const mergedCacheMap = new Map();
export function previewEffectCached(effect, timeMs) {
  if (!effect) return null;
  const key = previewEffectKey(effect, timeMs);
  const hit = mergedCacheMap.get(effect.id);
  if (hit && hit.key === key) return hit.value;
  const value = mergeGrouped(previewEffectGrouped(effect, { timeMs }));
  mergedCacheMap.set(effect.id, { key, value });
  if (mergedCacheMap.size > 24) mergedCacheMap.delete(mergedCacheMap.keys().next().value);
  return value;
}

/** 测速/调试用：清掉缓存（改了预览上限之类的全局量之后调用） */
export function clearEffectPreviewCache() {
  cacheMap.clear();
  mergedCacheMap.clear();
}