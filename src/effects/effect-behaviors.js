// 层上的行为是 { type, on, params } 数组：同类型可以出现多次，列表顺序就是执行顺序。
// 关掉的行为参数会保留；未知类型、非发射器层一律拒绝（不悄悄改）。

import { defaultBehavior, BEHAVIORS } from '../script/emitters.js';
import { MAX_BEHAVIORS } from './effect-model.js';

export function behaviorTypes() {
  return Object.keys(BEHAVIORS);
}

export function behaviorLabelKey(type) {
  const def = BEHAVIORS[type];
  return def ? def.label : null;
}

/** 层上第一条某类型的行为（没有则 null）。 */
export function getBehavior(layer, type) {
  if (!layer || !Array.isArray(layer.behaviors)) return null;
  return layer.behaviors.find(b => b && b.type === type) || null;
}

/**
 * 往列表尾部加一条行为（同类型可以重复加、可叠加）。
 * @returns {{ok:boolean, behavior?:object, error?:string}}
 */
export function addBehavior(layer, type) {
  if (!layer || layer.kind !== 'emitter') return { ok: false, error: '只有发射器层能挂行为' };
  if (!BEHAVIORS[type]) return { ok: false, error: '没有这种行为：' + type };
  if (!Array.isArray(layer.behaviors)) layer.behaviors = [];
  if (layer.behaviors.length >= MAX_BEHAVIORS) return { ok: false, error: '行为数已达上限 ' + MAX_BEHAVIORS };
  const behavior = { type, on: true, params: { ...defaultBehavior(type).params } };
  layer.behaviors.push(behavior);
  return { ok: true, behavior };
}

/**
 * 删掉第 index 条行为。
 * @returns {{ok:boolean, removed?:object, error?:string}}
 */
export function removeBehaviorAt(layer, index) {
  if (!layer || !Array.isArray(layer.behaviors)) return { ok: false, error: '没有行为列表' };
  if (index < 0 || index >= layer.behaviors.length) return { ok: false, error: '下标越界：' + index };
  return { ok: true, removed: layer.behaviors.splice(index, 1)[0] };
}

/**
 * 开关第 index 条行为（参数不动，关掉时参数照旧保留）。
 * @returns {{ok:boolean, behavior?:object, error?:string}}
 */
export function setBehaviorAt(layer, index, on) {
  if (!layer || !Array.isArray(layer.behaviors)) return { ok: false, error: '没有行为列表' };
  const b = layer.behaviors[index];
  if (!b) return { ok: false, error: '下标越界：' + index };
  b.on = !!on;
  return { ok: true, behavior: b };
}

/**
 * 按类型开关一条行为（勾选式兼容入口）。
 * @returns {{ok:boolean, behavior?:object, error?:string}}
 */
export function setBehavior(layer, type, on) {
  if (!layer || layer.kind !== 'emitter') return { ok: false, error: '只有发射器层能挂行为' };
  if (!BEHAVIORS[type]) return { ok: false, error: '没有这种行为：' + type };
  if (!Array.isArray(layer.behaviors)) layer.behaviors = [];
  const existing = getBehavior(layer, type);
  if (on) {
    if (existing) {
      existing.on = true;
      return { ok: true, behavior: existing };
    }
    if (layer.behaviors.length >= MAX_BEHAVIORS) return { ok: false, error: '行为数已达上限 ' + MAX_BEHAVIORS };
    const behavior = { type, on: true, params: { ...defaultBehavior(type).params } };
    layer.behaviors.push(behavior);
    return { ok: true, behavior };
  }
  if (existing) existing.on = false;
  return { ok: true, behavior: existing };
}

/** 勾选状态（面板用）。 */
export function isBehaviorOn(layer, type) {
  const b = getBehavior(layer, type);
  return !!(b && b.on);
}