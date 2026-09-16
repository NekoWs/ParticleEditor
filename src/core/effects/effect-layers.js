// 效果层的增删/排序/开关（多层编辑的数据层）。
//
// 为什么纯函数：层的顺序就是渲染/导出顺序（合成到缓冲区的次序由它决定），
// 增删排序的边界（删到只剩一层怎么办、移动越界怎么办）必须用测试钉死，
// 不能让面板在用户点几下之后留下非法效果。
//
// 边界规则：
// - 至少保留一层：removeLayer 删到只剩一层时拒绝（返回 ok:false），
//   效果没有层的状态在模型校验里是 error（effect-has-no-layer），不该由 UI 造出来。
// - 移动/删除的索引越界一律拒绝，不做「悄悄挪到最近合法位置」——静默修正会让
//   用户看到与操作不符的结果，属于静默降级。

import { defaultEmitterLayer, normalizeLayer, MAX_LAYERS, PLACEMENT_TYPES, defaultPlacement } from './effect-model.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

/** 加一层发射器。name 缺省用「层 N」。返回 { ok, layer, index }。 */
export function addEmitterLayer(effect, opts = {}) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  if (effect.layers.length >= MAX_LAYERS) return { ok: false, error: '层数已达上限 ' + MAX_LAYERS };
  const index = num(opts.index);
  const at = Number.isFinite(index) ? Math.max(0, Math.min(effect.layers.length, index)) : effect.layers.length;
  const layer = normalizeLayer(defaultEmitterLayer(opts.name || ('层 ' + (effect.layers.length + 1))));
  effect.layers.splice(at, 0, layer);
  return { ok: true, layer, index: at };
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

/** 加一层脚本（阶段 4 接回）。缺省源码是空 setup——**合法**（0 粒子，不是错误）。 */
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
 * 换排布类型：换成该类型的默认参数，但**保留同名参数**（count/radius/size 这类跨排布共用的值
 * 不丢——用户刚调好的半径不该因为从环换到圆盘就归零）。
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