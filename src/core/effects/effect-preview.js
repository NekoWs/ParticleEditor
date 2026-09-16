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
 * 一条效果在某个时刻的预览点。
 * @param {object} effect 效果（effect-model 的形状）
 * @param {{timeMs?:number, layerCap?:number}} [opts] timeMs 不给则用 0
 * @returns {{positions:Float32Array, colors:Float32Array, sizes:Float32Array, quats:Float32Array,
 *            count:number, truncated:boolean, time:number, layers:number, errors:string[],
 *            blend:'normal'|'additive'}}
 */
export function previewEffect(effect, opts = {}) {
  const time = quantizePreviewTime(opts.timeMs == null ? 0 : opts.timeMs);
  const cap = Math.max(1, opts.layerCap == null ? PREVIEW_LAYER_CAP : opts.layerCap | 0);
  const empty = {
    positions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), quats: new Float32Array(0),
    count: 0, truncated: false, time, layers: 0, errors: [], blend: 'normal',
  };
  if (!effect || !Array.isArray(effect.layers)) return empty;

  // 效果块的时间门控：播放端按函数对象的 st/duration 决定可见性（局部时间 = t − st），
  // 预览必须用同一套规则——否则「把起始拖到 1500ms」在预览里毫无变化，而游戏里前 1.5 秒是空的。
  const start = Number(effect.start) || 0;
  const local = time - start;
  if (local < 0 || (Number(effect.duration) > 0 && local > Number(effect.duration))) {
    return { ...empty, time, gated: true };
  }
  const center = Array.isArray(effect.center) ? effect.center : [0, 0, 0];

  const chunks = [];
  const errors = [];
  let truncated = false;
  let layers = 0;
  let additive = false;
  for (const layer of effect.layers) {
    if (!layer || layer.enabled === false) continue;
    // 混合模式上报给视口（render.setPreviewBuffers 据此换加法材质）：
    // 预览必须和播放端看到的一致——普通混着看和加法混着看是两个观感。
    if (layer.blend === 'additive') additive = true;
    // 脚本层（阶段 4 接回）：用同一个运行时真跑（runProgramPreview），跑不动就如实报错
    if (layer.kind === 'script') {
      layers++;
      const src = String(layer.source || '').trim();
      if (!src) { errors.push((layer.name || '层') + '：脚本为空'); continue; }
      const check = validateScriptSource(src);
      if (!check.ok) { errors.push((layer.name || '层') + '：脚本错误 ' + (check.error || '')); continue; }
      try {
        const r = runProgramPreview(src, { seed: 0, timeMs: local, maxParticles: cap });
        if (r.particles.length > 0) chunks.push(scriptChunk(r.particles));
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
    }, { timeMs: local, maxParticles: cap });
    if (!r) continue;
    if (r.error) { errors.push((layer.name || '层') + '：' + r.error); continue; }
    if (r.count > 0) chunks.push(r);
    if (r.truncated) truncated = true;
  }

  const total = chunks.reduce((n, c) => n + c.count, 0);
  const positions = new Float32Array(total * 3);
  const colors = new Float32Array(total * 4);
  const sizes = new Float32Array(total * 3);
  const quats = new Float32Array(total * 4);
  let off = 0;
  for (const c of chunks) {
    positions.set(c.positions.subarray(0, c.count * 3), off * 3);
    // 效果中心（静态整体位移）：导出时映射成函数对象的 center，预览必须同款
    for (let i = 0; i < c.count; i++) {
      positions[off * 3 + i * 3] += center[0];
      positions[off * 3 + i * 3 + 1] += center[1];
      positions[off * 3 + i * 3 + 2] += center[2];
    }
    // 颜色/大小缺失时给中性值：预览不该因为某个层没给颜色就整片变黑
    if (c.colors) colors.set(c.colors.subarray(0, c.count * 4), off * 4);
    else colors.fill(1, off * 4, (off + c.count) * 4);
    if (c.sizes) sizes.set(c.sizes.subarray(0, c.count * 3), off * 3);
    else sizes.fill(1, off * 3, (off + c.count) * 3);
    if (c.quats) quats.set(c.quats.subarray(0, c.count * 4), off * 4);
    else { quats[off * 4 + 3] = 1; for (let i = 1; i < c.count; i++) quats[(off + i) * 4 + 3] = 1; }
    off += c.count;
  }
  return { positions, colors, sizes, quats, count: total, truncated, time, layers, errors, blend: additive ? 'additive' : 'normal' };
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

/** 预览缓存键：层数据 + 量化后的时刻（参数变了或播放头跨过 50ms 才重跑） */
export function previewEffectKey(effect, timeMs) {
  if (!effect) return 'none';
  return JSON.stringify([effect.id, effect.start, effect.duration, effect.center, effect.layers || [], quantizePreviewTime(timeMs)]);
}

let cacheKey = null;
let cacheValue = null;

/** 带缓存的预览（视口每帧调用它）。命中缓存时返回**同一个对象**，调用方可以直接比较引用。 */
export function previewEffectCached(effect, timeMs) {
  const key = previewEffectKey(effect, timeMs);
  if (key === cacheKey && cacheValue) return cacheValue;
  cacheKey = key;
  cacheValue = previewEffect(effect, { timeMs });
  return cacheValue;
}

/** 测速/调试用：清掉缓存（改了预览上限之类的全局量之后调用） */
export function clearEffectPreviewCache() {
  cacheKey = null;
  cacheValue = null;
}