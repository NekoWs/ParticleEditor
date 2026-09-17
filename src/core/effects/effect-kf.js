// 效果属性的关键帧轨道（第三轮重构）：
// layer.tracks = { [目标]: { kf: [[ms, value], …] } }，时间轴菱形编辑、面板 ◆ 建轨、
// 「有轨道时改参数 = 在当前时间打关键帧」。
//
// 可建轨的目标（只有**能编译**的才列出来）：
// - emit.count / emit.scale / emit.opacity / emit.color：编译成显隐门控 / 缩放 / 透明度 / 颜色（见 emit-compile）
// - offset.x / offset.y / offset.z：层位移（漂移行为的替代；增量式编译，不与行为打架）
// - bhv.<类型>.<参数>：行为参数曲线（原来面板上「＋曲线」的归宿——曲线进时间轴）
//
// 数值语义：kf 值就是模型里的原始值（count 个、scale 倍率、opacity 0..1、
// color 为 [r,g,b] 数组、offset 为世界单位、行为参数同行为定义）。颜色轨道每条 kf
// 存 [r,g,b]，三个通道共用同一组时间点。

import { varKfValue } from '../script/easing.js';
import { BEHAVIORS, PLACEMENT_PARAMS } from '../script/emitters.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';

// 轨道目标清单（面板「建轨」菜单与时间轴行都用它）。
// 新增轨道必须能编译（emit-compile 有对应消费方），否则就是给用户一个假入口。
export function layerTrackTargets(layer) {
  const out = [];
  const emit = [
    ['emit.count', 'eff.param.count', 'count'],
    ['emit.scale', 'eff.param.scale', 'scale'],
    ['emit.opacity', 'eff.param.opacity', 'opacity'],
    ['emit.color', 'eff.param.color', 'color'],
  ];
  for (const [target, labelKey, kind] of emit) out.push({ target, labelKey, kind });
  // 半径：只有带 radius 参数的排布才有意义（setup 按单位半径铺点、process 缩放，见 emit-compile __radius）
  const pt = layer.placement && layer.placement.type;
  if (pt && PLACEMENT_PARAMS[pt] && Object.prototype.hasOwnProperty.call(PLACEMENT_PARAMS[pt], 'radius')) {
    out.push({ target: 'placement.radius', labelKey: 'eff.param.radius', kind: 'radius' });
  }
  out.push({ target: 'offset.x', labelKey: 'eff.param.x', kind: 'offset' });
  out.push({ target: 'offset.y', labelKey: 'eff.param.y', kind: 'offset' });
  out.push({ target: 'offset.z', labelKey: 'eff.param.z', kind: 'offset' });
  // 层整体旋转（绕层中心，度）
  out.push({ target: 'rot.x', labelKey: 'eff.param.rotX', kind: 'rot' });
  out.push({ target: 'rot.y', labelKey: 'eff.param.rotY', kind: 'rot' });
  out.push({ target: 'rot.z', labelKey: 'eff.param.rotZ', kind: 'rot' });
  // 行为参数（只有开着的行为的参数才允许建轨——行为关了轨道没有宿主）
  for (const b of layer.behaviors || []) {
    if (b.on === false || !BEHAVIORS[b.type]) continue;
    for (const key of Object.keys(BEHAVIORS[b.type].params)) {
      out.push({ target: 'bhv.' + b.type + '.' + key, labelKey: 'bhv.' + b.type, paramKey: key, kind: 'behavior' });
    }
  }
  return out;
}

// 效果级轨道（当前只有中心点）
export function effectTrackTargets() {
  return [
    { target: 'center.x', labelKey: 'eff.param.x', kind: 'center' },
    { target: 'center.y', labelKey: 'eff.param.y', kind: 'center' },
    { target: 'center.z', labelKey: 'eff.param.z', kind: 'center' },
  ];
}

// 轨道宿主统一约定：layer / effect 都有 .tracks 字段，下列函数对两者通用。
/** 轨道是否存在且有帧 */
export function effTrackOf(owner, target) {
  const t = owner && owner.tracks ? owner.tracks[target] : null;
  return t && Array.isArray(t.kf) ? t.kf : null;
}

export function effTrackExists(owner, target) {
  const kf = effTrackOf(owner, target);
  return !!(kf && kf.length > 0);
}

/** 建轨（空轨道 = 无帧时不算有轨；面板用「有帧」判定） */
export function effTrackEnsure(owner, target) {
  if (!owner.tracks) owner.tracks = {};
  if (!owner.tracks[target]) owner.tracks[target] = { kf: [] };
  return owner.tracks[target];
}

export function effTrackRemove(owner, target) {
  if (owner && owner.tracks) delete owner.tracks[target];
}

/** 在 ms 处打一帧（已有时刻覆盖；按时刻排序；沿用已有帧的缓动位） */
export function effTrackSetKf(owner, target, ms, value) {
  const t = effTrackEnsure(owner, target);
  const i = t.kf.findIndex(k => k[0] === ms);
  if (i >= 0) {
    t.kf[i][1] = value;
  } else {
    t.kf.push([ms, value]);
    t.kf.sort((a, b) => a[0] - b[0]);
  }
  return t.kf;
}

export function effTrackDelKf(owner, target, ms) {
  const t = effTrackOf(owner, target);
  if (!t) return;
  const i = t.findIndex(k => k[0] === ms);
  if (i >= 0) t.splice(i, 1);
  // 删光最后一帧就把整条轨道拿掉：留 {kf:[]} 会被归一化保留并写盘，
  // 行/面板都按「有帧」判定，用户看不见也清不掉。
  if (t.length === 0 && owner.tracks && owner.tracks[target]) delete owner.tracks[target];
}

/** 轨道在 ms 处的值；无轨道回退到基础值。 */
export function effTrackValueAt(owner, target, ms) {
  const kf = effTrackOf(owner, target);
  if (kf && kf.length > 0) return varKfValue(kf, ms);
  return effBaseValue(owner, target);
}

/** 属性的基础值（轨道外的模型值；layer 与 effect 通用） */
export function effBaseValue(owner, target) {
  if (!owner) return 0;
  if (target === 'offset.x') return (owner.offset || [0, 0, 0])[0];
  if (target === 'offset.y') return (owner.offset || [0, 0, 0])[1];
  if (target === 'offset.z') return (owner.offset || [0, 0, 0])[2];
  if (target === 'rot.x') return (owner.rot || [0, 0, 0])[0];
  if (target === 'rot.y') return (owner.rot || [0, 0, 0])[1];
  if (target === 'rot.z') return (owner.rot || [0, 0, 0])[2];
  if (target === 'center.x') return (owner.center || [0, 0, 0])[0];
  if (target === 'center.y') return (owner.center || [0, 0, 0])[1];
  if (target === 'center.z') return (owner.center || [0, 0, 0])[2];
  if (target === 'placement.radius') return owner.placement && owner.placement.params ? owner.placement.params.radius : 0;
  if (target === 'emit.count') {
    // 数量与排布同源：UI 上只有一条「数量」行（排布优先），它的轨道挂在 emit.count 上
    if (owner.placement && owner.placement.params && Object.prototype.hasOwnProperty.call(owner.placement.params, 'count')) {
      return owner.placement.params.count;
    }
    return owner.emit ? owner.emit.count : 0;
  }
  if (target.startsWith('emit.')) {
    const k = target.slice(5);
    return owner.emit ? owner.emit[k] : 0;
  }
  if (target.startsWith('bhv.')) {
    const m = /^bhv\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(target);
    const b = owner.behaviors ? owner.behaviors.find(x => x.type === m[1]) : null;
    return b && b.params ? b.params[m[2]] : 0;
  }
  return 0;
}

/** 把「有轨道时改参数」的值写进当前时间（50ms 量化）；无轨道时写基础值。 */
export function effTrackWrite(owner, target, value, timeMs) {
  const kf = effTrackOf(owner, target);
  if (kf && kf.length > 0) {
    effTrackSetKf(owner, target, quantizePreviewTime(timeMs), value);
    return true;
  }
  // 无轨道 → 基础值
  if (target === 'offset.x') owner.offset[0] = value;
  else if (target === 'offset.y') owner.offset[1] = value;
  else if (target === 'offset.z') owner.offset[2] = value;
  else if (target === 'rot.x') owner.rot[0] = value;
  else if (target === 'rot.y') owner.rot[1] = value;
  else if (target === 'rot.z') owner.rot[2] = value;
  else if (target === 'center.x') owner.center[0] = value;
  else if (target === 'center.y') owner.center[1] = value;
  else if (target === 'center.z') owner.center[2] = value;
  else if (target === 'placement.radius') owner.placement.params.radius = value;
  else if (target === 'emit.count') {
    // 与排布同源：写基础值也写排布那份（编译侧扁平形状按排布参数覆盖 emit）
    if (owner.placement && owner.placement.params && Object.prototype.hasOwnProperty.call(owner.placement.params, 'count')) {
      owner.placement.params.count = value;
    } else {
      owner.emit.count = value;
    }
  }
  else if (target.startsWith('emit.')) owner.emit[target.slice(5)] = value;
  else if (target.startsWith('bhv.')) {
    const m = /^bhv\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(target);
    const b = owner.behaviors.find(x => x.type === m[1]);
    if (b) { b.params = b.params || {}; b.params[m[2]] = value; }
  }
  return false;
}

/**
 * 循环关键帧生成器（「呼吸」的替代工具）：在效果时长内铺一组正弦环，
 * 值 = base + amp·sin(2π·t/period)。返回 kf 数组 [[ms, value], …]（直接可写进轨道）。
 */
export function effLoopKeys(base, amp, periodMs, durationMs) {
  const period = Math.max(50, Number(periodMs) || 1000);
  const loops = Math.max(1, Math.ceil(durationMs / period));
  const per = Math.max(1, Math.min(16, Math.round(period / 50)));   // 每周期最多 16 帧
  const kf = [];
  for (let i = 0; i <= loops * per; i++) {
    const t = Math.min(durationMs, Math.round(period * i / per));
    const v = base + amp * Math.sin((i / per) * 6.2831853);
    kf.push([t, Math.round(v * 10000) / 10000]);
    if (t >= durationMs) break;
  }
  return kf;
}

/** 面板显示名（层名 + 属性名） */
export function effTrackLabel(layer, target, t) {
  const l = layer && layer.name ? layer.name : '层';
  const label = t ? t(target) : target;
  return l + ' · ' + label;
}