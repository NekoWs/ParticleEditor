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
export function varsToContainer(layer) {
  const out = {};
  for (const v of (layer && layer.vars) || []) {
    if (!v || !isValidVarName(v.name)) continue;
    const kf = effTrackOf(layer, varTrackTarget(v.name)) || [];
    out[v.name] = { base: Number(v.base) || 0, kf: kf.map(k => [k[0], k[1]]) };
  }
  return out;
}

/** 预览运行时注入表：形状与容器一致（{name:{base,kf}}），preview-runtime 按 env.t 实时求值。 */
export function varsToPreview(layer) {
  return varsToContainer(layer);
}