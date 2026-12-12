// 效果属性关键帧轨道：layer.tracks = { [目标]: { kf: [[ms, value], …] } }；目标只有能编译的才可建轨。
// kf 值即模型原始值（count 个、scale 倍率、opacity 0..1、color [r,g,b]、center/radius 世界单位、rot 度）。

import { varKfValue } from '../script/easing.js';
import { activeLightFields, lightSegment, LIGHT_SHAPE_FIELDS } from '../script/particle-light.js';
import { BEHAVIORS, PLACEMENT_PARAMS } from '../script/emitters.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';

// 轨道目标清单（面板「建轨」菜单与时间轴行都用它）。
// 新增轨道必须能编译（emit-compile 里有地方用它），否则就是给用户一个假入口。
export function layerTrackTargets(layer) {
  const rotation = ['x', 'y', 'z'].map(axis => ({
    target: 'rot.' + axis, labelKey: 'eff.param.rot' + axis.toUpperCase(), kind: 'rot',
  }));
  if (layer.kind === 'script') {
    const variables = (layer.vars || []).filter(v => v?.name)
      .map(v => ({ target: 'vars.' + v.name, labelKey: v.name, kind: 'var', raw: true }));
    return [...rotation, ...variables];
  }
  const out = [];
  const emit = [
    ['emit.count', 'eff.param.count', 'count'],
    ['emit.scale', 'eff.param.scale', 'scale'],
    ['emit.opacity', 'eff.param.opacity', 'opacity'],
    ['emit.color', 'eff.param.color', 'color'],
    ['emit.lightIntensity', 'eff.param.lightIntensity', 'lightIntensity'],
    ['emit.life', 'eff.param.life', 'life'],
  ];
  for (const [target, labelKey, kind] of emit) out.push({ target, labelKey, kind });
  for (const { key } of activeLightFields(layer.emit?.lightShape)) {
    out.push({ target: 'lightShape.' + key, labelKey: 'eff.light.' + key, kind: 'lightShape' });
  }
  // 半径：只有带 radius 参数的排布才有意义（setup 按单位半径铺点、process 缩放，见 emit-compile __radius）
  const pt = layer.placement && layer.placement.type;
  if (pt && PLACEMENT_PARAMS[pt] && Object.prototype.hasOwnProperty.call(PLACEMENT_PARAMS[pt], 'radius')) {
    out.push({ target: 'placement.radius', labelKey: 'eff.param.radius', kind: 'radius' });
  }
  out.push({ target: 'pos.x', labelKey: 'eff.param.x', kind: 'pos' });
  out.push({ target: 'pos.y', labelKey: 'eff.param.y', kind: 'pos' });
  out.push({ target: 'pos.z', labelKey: 'eff.param.z', kind: 'pos' });
  out.push(...rotation);
  // 行为参数（只有开着的行为才允许建轨——行为一关，轨道没地方挂了）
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

// layer / effect 都有 .tracks 字段，下面这些函数对两者通用。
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

/** 在 ms 处打一帧（同一时刻覆盖；按时刻排序；保留原帧的缓动参数） */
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
  // 删光最后一帧就把整条轨道拿掉：留 {kf:[]} 会被保留下来并写盘，
  // 行/面板都按「有帧」判定，用户看不见也清不掉。
  if (t.length === 0 && owner.tracks && owner.tracks[target]) delete owner.tracks[target];
}

function effectKeyTime(kf, localMs) {
  const snapped = quantizePreviewTime(localMs);
  if (kf?.some(k => k[0] === localMs)) return localMs;
  if (kf?.some(k => k[0] === snapped)) return snapped;
  return null;
}

export function hasEffectKey(owner, target, localMs) {
  return effectKeyTime(effTrackOf(owner, target), localMs) !== null;
}

export function toggleEffectKey(owner, target, localMs, base = effBaseValue(owner, target)) {
  const kf = effTrackOf(owner, target);
  const existing = effectKeyTime(kf, localMs);
  if (existing !== null) {
    effTrackDelKf(owner, target, existing);
    return false;
  }
  const time = quantizePreviewTime(localMs);
  const value = kf?.length ? effTrackValueAt(owner, target, time) : base;
  effTrackSetKf(owner, target, time, Array.isArray(value) ? value.slice() : value);
  return true;
}

/** 轨道在 ms 处的值；无轨道回退到基础值。 */
export function effTrackValueAt(owner, target, ms) {
  const kf = effTrackOf(owner, target);
  if (target.startsWith('lightShape.')) {
    const key = target.slice('lightShape.'.length);
    const value = kf?.length ? varKfValue(kf, ms, lightSegment(key, owner.emit.lightShape, owner.tracks)) : effBaseValue(owner, target);
    return key === 'inner' ? Math.min(value, effTrackValueAt(owner, 'lightShape.outer', ms)) : value;
  }
  if (kf && kf.length > 0) return varKfValue(kf, ms);
  return effBaseValue(owner, target);
}

export function effVectorAt(owner, property, ms) {
  return ['x', 'y', 'z'].map(axis => effTrackValueAt(owner, property + '.' + axis, ms));
}

/** 属性的基础值（轨道外的模型值；layer 与 effect 通用） */
export function effBaseValue(owner, target) {
  if (!owner) return 0;
  if (target.startsWith('lightShape.')) return owner.emit?.lightShape?.[LIGHT_SHAPE_FIELDS.findIndex(f => target === 'lightShape.' + f.key)] ?? 0;
  if (target === 'pos.x') return (owner.pos || [0, 0, 0])[0];
  if (target === 'pos.y') return (owner.pos || [0, 0, 0])[1];
  if (target === 'pos.z') return (owner.pos || [0, 0, 0])[2];
  if (target === 'rot.x') return (owner.rot || [0, 0, 0])[0];
  if (target === 'rot.y') return (owner.rot || [0, 0, 0])[1];
  if (target === 'rot.z') return (owner.rot || [0, 0, 0])[2];
  if (target === 'center.x') return (owner.center || [0, 0, 0])[0];
  if (target === 'center.y') return (owner.center || [0, 0, 0])[1];
  if (target === 'center.z') return (owner.center || [0, 0, 0])[2];
  if (target === 'placement.radius') return owner.placement && owner.placement.params ? owner.placement.params.radius : 0;
  if (target === 'emit.count') {
    if (owner.placement?.type === 'pointset') return owner.placement.pointSet?.points?.length ?? 0;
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
  if (target.startsWith('vars.')) {
    const v = owner.vars ? owner.vars.find(x => x && x.name === target.slice(5)) : null;
    return v ? Number(v.base) || 0 : 0;
  }
  if (target.startsWith('bhv.')) {
    const m = /^bhv\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(target);
    const b = owner.behaviors ? owner.behaviors.find(x => x.type === m[1]) : null;
    return b && b.params ? b.params[m[2]] : 0;
  }
  return 0;
}

/** 有轨道时更新当前帧或在 50ms 边界打帧；无轨道时写基础值。 */
export function effTrackWrite(owner, target, value, timeMs) {
  const kf = effTrackOf(owner, target);
  if (kf && kf.length > 0) {
    effTrackSetKf(owner, target, effectKeyTime(kf, timeMs) ?? quantizePreviewTime(timeMs), value);
    return true;
  }
  if (target === 'pos.x') owner.pos[0] = value;
  else if (target === 'pos.y') owner.pos[1] = value;
  else if (target === 'pos.z') owner.pos[2] = value;
  else if (/^rot\.[xyz]$/.test(target)) (owner.rot ??= [0, 0, 0])['xyz'.indexOf(target[4])] = value;
  else if (target === 'center.x') owner.center[0] = value;
  else if (target === 'center.y') owner.center[1] = value;
  else if (target === 'center.z') owner.center[2] = value;
  else if (target === 'placement.radius') owner.placement.params.radius = value;
  else if (target.startsWith('lightShape.')) {
    const index = LIGHT_SHAPE_FIELDS.findIndex(f => target === 'lightShape.' + f.key);
    if (index >= 0 && owner.emit?.lightShape?.length === 7) owner.emit.lightShape[index] = value;
  }
  else if (target === 'emit.count') {
    // 与排布同源：写基础值也写排布那份（编译侧用排布参数覆盖 emit）
    if (owner.placement && owner.placement.params && Object.prototype.hasOwnProperty.call(owner.placement.params, 'count')) {
      owner.placement.params.count = value;
    } else {
      owner.emit.count = value;
    }
  }
  else if (target.startsWith('emit.')) owner.emit[target.slice(5)] = value;
  else if (target.startsWith('vars.')) {
    const v = owner.vars ? owner.vars.find(x => x && x.name === target.slice(5)) : null;
    if (v) v.base = value;
  }
  else if (target.startsWith('bhv.')) {
    const m = /^bhv\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(target);
    const b = owner.behaviors.find(x => x.type === m[1]);
    if (b) { b.params = b.params || {}; b.params[m[2]] = value; }
  }
  return false;
}

/**
 * 循环关键帧生成器（「呼吸」的替代工具）：在效果时长内铺一组正弦波，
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
