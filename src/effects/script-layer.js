// 脚本层的共用工具：源码校验 + 变量名/映射规则。
// 校验只做语法解析、不动含义（含义解析归播放端，这里只报「可能写错了」）。

import { parseProgram } from '../script/script-lang.js';
import { effTrackOf } from './effect-kf.js';

/** 语法校验：{ ok, error? }。空源码也 ok（那是「还没写」而不是语法错）。 */
export function validateScriptSource(source) {
  const src = String(source || '').trim();
  if (!src) return { ok: true, empty: true };
  try {
    parseProgram(src);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/** 变量名是否合法（标识符）——不合法的变量名进不了容器，必须在编辑器里拦掉。 */
export function isValidVarName(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''));
}

/** 变量名 → 层轨道目标（变量关键帧挂在层轨道上，与发射器参数同规则）。 */
export function varTrackTarget(name) {
  return 'vars.' + name;
}

/**
 * 把层的 vars 转成容器里的 vars 对象：名字合法即进容器（不再有「暴露」开关）。
 * 初值 = base，关键帧来自层轨道 vars.<name>——与函数对象变量 {base, kf} 同一形状。
 */
export function varsToContainer(layer, start = 0) {
  const out = Object.create(null);
  for (const v of (layer && layer.vars) || []) {
    if (!v || !isValidVarName(v.name)) continue;
    const kf = effTrackOf(layer, varTrackTarget(v.name)) || [];
    // 层轨道按块内时间编辑，播放器用全局时间读取变量。
    out[v.name] = { base: Number(v.base) || 0, kf: kf.map(([ms, value, easing]) => {
      const frame = [ms + start, value];
      if (easing != null) frame.push(Array.isArray(easing) ? easing.slice() : easing);
      return frame;
    }) };
  }
  return out;
}

/** 预览运行时注入表：形状与容器一致（{name:{base,kf}}），preview-runtime 按 env.t 实时求值。 */
export function varsToPreview(layer, start = 0) {
  return varsToContainer(layer, start);
}

// 函数对象中心是静态支点；移动用 pos 增量，自转用 spin 绝对角度。
export function scriptTransformTracks(effect, layer, functionId) {
  const tracks = [];
  const start = Number(effect.start) || 0;
  for (const [i, axis] of ['x', 'y', 'z'].entries()) {
    const ids = ['f:' + functionId];
    const center = effTrackOf(effect, 'center.' + axis);
    if (center?.length) {
      const base = effect.center?.[i] ?? 0;
      tracks.push({ ids, pr: 'pos.' + axis, m: 'op',
        kf: center.map(([ms, value, easing]) => [start + ms, value - base, easing ?? 0]) });
    }
    const rot = effTrackOf(layer, 'rot.' + axis);
    const baseRot = layer.rot?.[i] ?? 0;
    if (rot?.length || baseRot !== 0) {
      tracks.push({ ids, pr: 'spin.' + axis, m: 'set',
        kf: rot?.length ? rot.map(([ms, value, easing]) => [start + ms, value, easing ?? 0]) : [[start, baseRot, 0]] });
    }
  }
  return tracks;
}
