// 脚本层的共用小工具（阶段 4）：源码校验 + 变量名/映射规则。
//
// 校验只做**语法解析**（编辑器脚本语法与播放端同源），不做语义改写——
// 硬规则：解析由播放端做，编辑器不重写语义；这里报的是「可能写错了」的告警/预览错误，
// 不是「我们替你改」。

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

/** 把层的 vars 映射成容器里的 vars 对象：只带暴露的、名字合法的。 */
export function varsToContainer(layer) {
  const out = {};
  for (const v of (layer && layer.vars) || []) {
    if (!v || v.expose !== true || !isValidVarName(v.name)) continue;
    out[v.name] = { base: Number(v.base) || 0, kf: [] };
  }
  return out;
}