// 行为列表式（阶段 3+，用户实测反馈「勾选式组合空间太小」）：层上的行为是
// `{ type, on, params }` 数组，**可重复添加同类型**（两个 spin、重力+阻力……），
// 列表顺序就是编译后的执行顺序。
//
// 面板动作（全部不碰 DOM，供 effect-panel 调用）：
// - `addBehavior`   ：往列表尾部按默认参数加一条（上限 MAX_BEHAVIORS）；
// - `removeBehaviorAt`：删掉第 index 条；
// - `setBehavior`   ：按类型开关一条（兼容旧勾选式语义：开着就开、没开着就新建；
//                     只影响第一条同类型行为，够 K7 走查与旧调用方用）。
// - `isBehaviorOn`  ：第一条同类型行为是否开着。
// 关掉的行为参数**保留**（重新打开还在，这是勾选式手感的核心——用户不会希望重开后
// 转速又变回默认）。未知类型/非发射器层一律拒绝，不做静默修正。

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
 * 列表式：往尾部加一条行为（可重复添加同类型，可叠加）。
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
 * 列表式：删掉第 index 条行为。
 * @returns {{ok:boolean, removed?:object, error?:string}}
 */
export function removeBehaviorAt(layer, index) {
  if (!layer || !Array.isArray(layer.behaviors)) return { ok: false, error: '没有行为列表' };
  if (index < 0 || index >= layer.behaviors.length) return { ok: false, error: '下标越界：' + index };
  return { ok: true, removed: layer.behaviors.splice(index, 1)[0] };
}

/**
 * 列表式：开关第 index 条行为（参数不动，与勾选式「关掉保留参数」同一手感）。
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