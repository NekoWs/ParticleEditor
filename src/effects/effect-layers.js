// 效果层的增删/排序/开关。只改数据，层的顺序就是渲染/导出顺序。
// 边界：至少保留一层；移动/删除索引越界一律拒绝（不悄悄修正）。

import { defaultEmitterLayer, normalizeLayer, MAX_LAYERS, PLACEMENT_TYPES, defaultPlacement } from './effect-model.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

/** 加一层发射器。name 没传就用「层 N」。返回 { ok, layer, index }。 */
export function addEmitterLayer(effect, opts = {}) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  if (effect.layers.length >= MAX_LAYERS) return { ok: false, error: '层数已达上限 ' + MAX_LAYERS };
  const index = num(opts.index);
  const at = Number.isFinite(index) ? Math.max(0, Math.min(effect.layers.length, index)) : effect.layers.length;
  const layer = normalizeLayer(defaultEmitterLayer(opts.name || ('层 ' + (effect.layers.length + 1))));
  effect.layers.splice(at, 0, layer);
  return { ok: true, layer, index: at };
}

/** 副本紧邻源层，轨道、贴图设置和拖尾截面都可以独立编辑。 */
export function duplicateLayer(effect, index, suffix) {
  const list = effect?.layers;
  if (!Number.isInteger(index) || !list?.[index] || list.length >= MAX_LAYERS) return null;
  const copy = structuredClone(list[index]);
  const tail = ' ' + suffix;
  copy.name = (copy.name || '').slice(0, Math.max(0, 64 - tail.length)) + tail;
  list.splice(index + 1, 0, copy);
  return index + 1;
}

/** 删一层。只剩一层时拒绝；索引越界拒绝。返回 { ok, removed }。 */
export function removeLayer(effect, index) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  if (effect.layers.length <= 1) return { ok: false, error: '至少保留一层' };
  const i = num(index);
  if (!Number.isInteger(i) || i < 0 || i >= effect.layers.length) return { ok: false, error: '索引越界' };
  const [removed] = effect.layers.splice(i, 1);
  return { ok: true, removed };
}

/** 移动一层。返回 { ok }。 */
export function moveLayer(effect, from, to) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  const a = num(from), b = num(to);
  if (!Number.isInteger(a) || !Number.isInteger(b)
    || a < 0 || a >= effect.layers.length || b < 0 || b >= effect.layers.length) {
    return { ok: false, error: '索引越界' };
  }
  if (a === b) return { ok: true };
  const [layer] = effect.layers.splice(a, 1);
  effect.layers.splice(b, 0, layer);
  return { ok: true };
}

/** 开关一层（enabled 标志）。返回 { ok }。 */
export function toggleLayer(effect, index, on) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  const i = num(index);
  if (!Number.isInteger(i) || i < 0 || i >= effect.layers.length) return { ok: false, error: '索引越界' };
  effect.layers[i].enabled = on !== false;
  return { ok: true, enabled: effect.layers[i].enabled };
}

/** 关掉所有层再开第 index 层（「只看这一层」的快速开关）。返回 { ok }。 */
export function soloLayer(effect, index) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  const i = num(index);
  if (!Number.isInteger(i) || i < 0 || i >= effect.layers.length) return { ok: false, error: '索引越界' };
  effect.layers.forEach((l, j) => { l.enabled = j === i; });
  return { ok: true };
}

/** 加一层脚本。默认源码是空 setup（0 粒子，合法）。 */
export function addScriptLayer(effect, opts = {}) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  if (effect.layers.length >= MAX_LAYERS) return { ok: false, error: '层数已达上限 ' + MAX_LAYERS };
  const index = num(opts.index);
  const at = Number.isFinite(index) ? Math.max(0, Math.min(effect.layers.length, index)) : effect.layers.length;
  const layer = normalizeLayer({
    kind: 'script',
    name: opts.name || ('脚本层 ' + (effect.layers.length + 1)),
    enabled: true,
    source: 'func setup() {\n}\n',
    vars: [],
  });
  effect.layers.splice(at, 0, layer);
  return { ok: true, layer, index: at };
}

/**
 * 换排布类型：换成该类型默认参数，但保留同名参数（count/radius/size 等跨排布共用的值不丢）。
 * @returns {{ok:boolean, placement?:object, error?:string}}
 */
export function changePlacement(layer, type) {
  if (!layer || layer.kind !== 'emitter') return { ok: false, error: '只有发射器层有排布' };
  if (!PLACEMENT_TYPES.includes(type)) return { ok: false, error: '没有这种排布：' + type };
  const oldParams = (layer.placement && layer.placement.params) || {};
  const next = defaultPlacement(type);
  for (const k of Object.keys(next.params)) {
    if (k in oldParams) next.params[k] = oldParams[k];
  }
  layer.placement = next;
  return { ok: true, placement: next };
}