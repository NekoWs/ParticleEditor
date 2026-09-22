// 脚本层的共用工具：源码校验 + 变量名/映射规则。
// 校验只做语法解析、不动含义（含义解析归播放端，这里只报「可能写错了」）。

import { parseProgram } from '../script/script-lang.js';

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

/** 把层的 vars 转成容器里的 vars 对象：只带暴露的、名字合法的。 */
export function varsToContainer(layer) {
  const out = {};
  for (const v of (layer && layer.vars) || []) {
    if (!v || v.expose !== true || !isValidVarName(v.name)) continue;
    out[v.name] = { base: Number(v.base) || 0, kf: [] };
  }
  return out;
}

/** 把层的 vars 转成预览运行时的注入表（数值 = base）：模型里脚本层 vars 只有 base 没有 kf，
 *  与导出端容器里的初值同一份，编辑器预览和游戏跑同一段程序、同一组数。 */
export function varsToPreview(layer) {
  const out = {};
  for (const v of (layer && layer.vars) || []) {
    if (!v || v.expose !== true || !isValidVarName(v.name)) continue;
    out[v.name] = Number(v.base) || 0;
  }
  return out;
}