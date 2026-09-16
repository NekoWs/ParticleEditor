// 行为勾选式（阶段 3）：层上的行为开关与参数。
//
// 层模型里的行为是 `{ type, on, params }` 数组。勾选式面板只有两个动作：
// - 勾上：没有这条行为就按默认参数加一条；**关掉再打开时保留之前调过的参数**
//   （这是「勾选式」的手感核心——用户不会希望重新打开自转后转速又变回 90）。
// - 取消：`on:false`，参数**保留**（重新勾上还在）。
// 未知类型/非发射器层一律拒绝，不做静默修正。

import { defaultBehavior, BEHAVIORS } from '../script/emitters.js';
import { MAX_BEHAVIORS } from './effect-model.js';

export function behaviorTypes() {
  return Object.keys(BEHAVIORS);
}

export function behaviorLabelKey(type) {
  const def = BEHAVIORS[type];
  return def ? def.label : null;
}

/** 层上某条行为（没有则 null）。 */
export function getBehavior(layer, type) {
  if (!layer || !Array.isArray(layer.behaviors)) return null;
  return layer.behaviors.find(b => b && b.type === type) || null;
}

/**
 * 开关一条行为。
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