// 手写脚本 process → TSL compute（P2 混合编译的 GPU 段编译器）。
// 语言语义（script-lang-spec.md §3）：setup/tick/process 的 this 只读；process 是**对象级**执行，
// 改粒子靠自行遍历 `for (const p of this.particles)`，写 `p.position`/`p.color` 等字段。
// 编译模型：对象级纯计算语句（let/赋值，只依赖 this.time 与局部量）内联进逐粒子体；
// `for (const p of this.particles)` 循环体按逐粒子存储读写编译；多个循环按顺序并入同一遍。
// 不支持（如实回退 CPU）：对象级全局读写、this.delta/duration/count/index/particles 以外字段、
// 自定义粒子字段、process 里 spawn/kill、noise/fbm/rand/ease 等未实现内建、字符串/lambda/obj/apply/when、
// 循环体内的 CPU 语句、含 tick 阶段（调用方检查）。
// 对象级「免同步」CPU 语句（不碰粒子，如字符串/print/纯 when）：编译为 mixedFree 标记，
// 由调用方用 VM（cap=0）每帧代跑，GPU 只跑粒子循环——免同步段不需要数据回传。
// TSL 节点是 Proxy 构造的，文件级压掉 WebStorm 对 .assign/.lessThan 等的误报。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures

import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Break, Continue, storage, instanceIndex, uniform, vec2, vec3, vec4,
  sin, cos, tan, asin, acos, atan, sqrt, abs, sign, exp, log, floor, ceil, round, fract, pow,
  min, max, mod, clamp, smoothstep, step, mix, length, dot, normalize, float, int, uint, select,
} from 'three/tsl';
import { parseProgram } from './parser.js';
import { classifyStmt, touchesParticles } from './gpu-subset.js';
import { PARTICLE_FIELDS, PARTICLE_FIELD_COUNT } from './emit-wgsl.js';

const F = PARTICLE_FIELDS;
// 自定义粒子字段（p.foo = v）：标准 27 字段之后追加最多 8 个 f32 槽，按脚本内首次出现顺序分配
export const CUSTOM_FIELD_BASE = PARTICLE_FIELD_COUNT;
export const CUSTOM_FIELDS_MAX = 8;
const FIELD_COMP = { x: F.px, y: F.py, z: F.pz };
const FIELD_VEC = {
  position: { off: F.px, dim: 3 },
  velocity: { off: F.vx, dim: 3 },
  color: { off: F.cr, dim: 4 },
  rotation: { off: F.rx, dim: 3 },
};
const FIELD_SCALAR = { scale: F.scale, life: F.life, glow: F.glow, light: F.light, billboard: F.billboard };
// 只读标准字段（VM 写它抛错，这里同样拒绝）
const FIELD_RO = { index: F.ix };
const SWIZZLE = { x: 'x', y: 'y', z: 'z', r: 'x', g: 'y', b: 'z', a: 'w' };

const BUILTINS = {
  sin: (a) => sin(a[0]),
  cos: (a) => cos(a[0]),
  tan: (a) => tan(a[0]),
  asin: (a) => asin(a[0]),
  acos: (a) => acos(a[0]),
  atan: (a) => atan(a[0]),
  atan2: (a) => atan(a[0].div(sqrt(a[0].mul(a[0]).add(a[1].mul(a[1]))).add(a[1])).mul(2.0)),
  sqrt: (a) => sqrt(a[0]),
  abs: (a) => abs(a[0]),
  sign: (a) => sign(a[0]),
  exp: (a) => exp(a[0]),
  log: (a) => log(a[0]),
  ln: (a) => log(a[0]),
  floor: (a) => floor(a[0]),
  ceil: (a) => ceil(a[0]),
  round: (a) => round(a[0]),
  fract: (a) => fract(a[0]),
  pow: (a) => pow(a[0], a[1]),
  min: (a) => min(a[0], a[1]),
  max: (a) => max(a[0], a[1]),
  mod: (a) => mod(a[0], a[1]),
  clamp: (a) => clamp(a[0], a[1], a[2]),
  smoothstep: (a) => smoothstep(a[0], a[1], a[2]),
  step: (a) => step(a[0], a[1]),
  mix: (a) => mix(a[0], a[1], a[2]),
  norm: (a) => length(a[0]),
  length: (a) => length(a[0]),
  dot: (a) => dot(a[0], a[1]),
  vec2: (a) => vec2(a[0], a[1]),
  vec3: (a) => vec3(a[0], a[1], a[2]),
  vec4: (a) => vec4(a[0], a[1], a[2], a[3]),
  vec: (a) => vec3(a[0], a[1], a[2]),
  float: (a) => float(a[0]),
  int: (a) => int(a[0]),
};
const TSL_BUILTIN_KEYS = new Set(Object.keys(BUILTINS));
const TSL_METHOD_KEYS = new Set(['normalize', 'length', 'dot']);

const unsupported = (msg) => { throw new Error(msg); };

// —— 编译上下文：p 是粒子（存储读写），this 只读（time）——
function readParticleField(name, T) {
  if (FIELD_SCALAR[name] != null) return T.R(FIELD_SCALAR[name]);
  if (FIELD_COMP[name] != null) return T.R(FIELD_COMP[name]);
  if (FIELD_RO[name] != null) return T.R(FIELD_RO[name]);
  const v = FIELD_VEC[name];
  if (v) {
    return v.dim === 3
      ? vec3(T.R(v.off), T.R(v.off + 1), T.R(v.off + 2))
      : vec4(T.R(v.off), T.R(v.off + 1), T.R(v.off + 2), T.R(v.off + 3));
  }
  const off = T.custom.get(name);
  if (off != null) return T.R(off);
  return unsupported('不支持的粒子字段 p.' + name);
}

function writeParticleField(name, node, T) {
  if (FIELD_RO[name] != null) return unsupported('p.' + name + ' 是只读字段');
  if (FIELD_SCALAR[name] != null) { T.W(FIELD_SCALAR[name]).assign(node); return; }
  if (FIELD_COMP[name] != null) { T.W(FIELD_COMP[name]).assign(node); return; }
  const v = FIELD_VEC[name];
  if (v) {
    for (let i = 0; i < v.dim; i++) T.W(v.off + i).assign(node.element(uint(i)));
    return;
  }
  const off = T.custom.get(name);
  if (off != null) { T.W(off).assign(node); return; }
  unsupported('不支持的粒子字段 p.' + name);
}

function compExpr(e, T) {
  if (e.type === 'num') return float(Number(e.value));
  if (e.type === 'bool') return float(e.value ? 1 : 0);
  if (e.type === 'var') {
    const v = T.scope.get(e.name);
    if (v === undefined) return unsupported('全局变量 ' + e.name + ' 在 GPU 段暂不支持');
    return v;
  }
  if (e.type === 'array') {
    const items = (e.items || []).map((x) => compExpr(x, T));
    if (items.length === 2) return vec2(items[0], items[1]);
    if (items.length === 3) return vec3(items[0], items[1], items[2]);
    if (items.length === 4) return vec4(items[0], items[1], items[2], items[3]);
    return unsupported('数组字面量只支持 2/3/4 元');
  }
  if (e.type === 'unary') {
    const v = compExpr(e.operand, T);
    if (e.op === '-') return v.negate();
    if (e.op === '+') return v;
    if (e.op === '!') return v.equal(0.0);
    return unsupported('一元运算符 ' + e.op);
  }
  if (e.type === 'binary') {
    const a = compExpr(e.left, T), b = compExpr(e.right, T);
    switch (e.op) {
      case '+': return a.add(b);
      case '-': return a.sub(b);
      case '*': return a.mul(b);
      case '/': return a.div(b);
      case '%': return mod(a, b);
      case '==': return a.equal(b);
      case '!=': return a.notEqual(b);
      case '<': return a.lessThan(b);
      case '<=': return a.lessThanEqual(b);
      case '>': return a.greaterThan(b);
      case '>=': return a.greaterThanEqual(b);
      case '&&': return a.and(b);
      case '||': return a.or(b);
      default: return unsupported('二元运算符 ' + e.op);
    }
  }
  if (e.type === 'ternary') return select(compExpr(e.elseExpr, T), compExpr(e.thenExpr, T), compExpr(e.cond, T));
  if (e.type === 'comp') {
    const tgt = e.target;
    if (tgt.type === 'var' && tgt.name === 'this') return unsupported('this 只读字段里没有 ' + e.comp);
    if (tgt.type === 'member') {
      // p.position.x / p.color.a 等向量/颜色分量（粒子上的裸分量按自定义字段，见 spec，不支持）
      const base = readMember(tgt, T);
      const sw = SWIZZLE[e.comp];
      if (!sw) return unsupported('分量 ' + e.comp);
      return base[sw];
    }
    const base = compExpr(tgt, T);
    const sw = SWIZZLE[e.comp];
    if (!sw) return unsupported('分量 ' + e.comp);
    return base[sw];
  }
  if (e.type === 'member') return readMember(e, T);
  if (e.type === 'index') {
    const base = compExpr(e.target, T);
    return base.element(uint(compExpr(e.index, T)));
  }
  if (e.type === 'call') {
    const c = e.callee;
    if (c.type === 'var') {
      const impl = BUILTINS[c.name];
      if (impl) return impl((e.args || []).map((x) => compExpr(x, T)));
      return compileFuncCall(c.name, (e.args || []).map((x) => compExpr(x, T)), T);
    }
    if (c.type === 'member') {
      const obj = compExpr(c.object, T);
      const arg0 = e.args && e.args[0] ? compExpr(e.args[0], T) : null;
      if (c.field === 'normalize') return normalize(obj);
      if (c.field === 'length') return length(obj);
      if (c.field === 'dot') return arg0 ? dot(obj, arg0) : unsupported('dot 需要实参');
      return unsupported('方法 ' + c.field + ' 暂无 GPU 实现');
    }
    return unsupported('调用形式暂不支持');
  }
  if (e.type === 'apply') return unsupported('apply 动态派发暂不支持');
  return unsupported('表达式 ' + (e.type || '?') + ' 暂不支持');
}

function readMember(m, T) {
  const obj = m.object;
  if (obj.type === 'var' && obj.name === 'this') {
    if (m.field === 'time') return T.timeN;
    return unsupported('this.' + m.field + ' 暂不支持（this 只读且仅 time 可用）');
  }
  if (obj.type === 'var' && obj.name === 'p') return readParticleField(m.field, T);
  return unsupported('成员访问 ' + m.field + ' 暂不支持');
}

function writeTarget(target, node, T) {
  if (target.type === 'comp') {
    const tgt = target.target;
    if (tgt.type === 'member') {
      const base = readMember(tgt, T);
      const sw = SWIZZLE[target.comp];
      if (!sw) return unsupported('写入分量 ' + target.comp);
      base[sw].assign(node);
      return;
    }
    const base = compExpr(tgt, T);
    const sw = SWIZZLE[target.comp];
    if (!sw) return unsupported('写入分量 ' + target.comp);
    base[sw].assign(node);
    return;
  }
  if (target.type === 'member') {
    if (target.object.type === 'var' && target.object.name === 'p') { writeParticleField(target.field, node, T); return; }
    return unsupported('写入目标 ' + target.field + ' 暂不支持（this 只读）');
  }
  if (target.type === 'var') {
    const v = T.scope.get(target.name);
    if (v === undefined) return unsupported('写入全局变量 ' + target.name + ' 暂不支持');
    v.assign(node);
    return;
  }
  unsupported('赋值目标 ' + (target.type || '?') + ' 暂不支持');
}

function compStmt(s, T) {
  if (T.term && T.term.v) return;   // 函数体里 return 之后不再发语句
  if (s.type === 'block') { for (const x of s.body || []) compStmt(x, T); return; }
  if (s.type === 'declare') {
    for (const d of s.decls || []) {
      const init = d.init ? compExpr(d.init, T) : float(0);
      T.scope.set(d.name, init.toVar());
    }
    return;
  }
  if (s.type === 'assign') { writeTarget(s.target, compExpr(s.value, T), T); return; }
  if (s.type === 'expr') { compExpr(s.expr, T); return; }
  if (s.type === 'if') {
    If(compExpr(s.cond, T), () => compStmt(s.then, T), s.els ? () => compStmt(s.els, T) : undefined);
    return;
  }
  if (s.type === 'while') {
    Loop(compExpr(s.cond, T), () => compStmt(s.body, T));
    return;
  }
  if (s.type === 'for') {
    if (s.init) compStmt(s.init, T);
    Loop(compExpr(s.cond, T), () => {
      compStmt(s.body, T);
      if (s.inc) compStmt(s.inc, T);
    });
    return;
  }
  if (s.type === 'break') { Break(); return; }
  if (s.type === 'continue') { Continue(); return; }
  if (s.type === 'return') {
    if (!T.inFunc) return unsupported('return 提前退出暂不支持');
    T.term.v = true;
    return;
  }
  unsupported('语句 ' + (s.type || '?') + ' 暂不支持');
}

// 自定义函数内联：参数绑定到实参节点，函数体按程序顺序发语句，return 截断后续
function compileFuncCall(name, args, T) {
  const fn = T.prog && T.prog.functions && T.prog.functions.get(name);
  if (!fn) return unsupported('内建 ' + name + ' 暂无 GPU 实现');
  if (T.stack.has(name)) return unsupported('递归调用 ' + name + ' 暂不支持');
  T.stack.add(name);
  const savedScope = T.scope, savedTerm = T.term, savedInFunc = T.inFunc;
  const inner = new Map(savedScope);
  for (let i = 0; i < (fn.params || []).length; i++) {
    inner.set(fn.params[i], (args[i] !== undefined ? args[i] : float(0)).toVar());
  }
  T.scope = inner;
  T.term = { v: false };
  T.inFunc = true;
  let ret = float(0);
  try {
    const body = fn.body && fn.body.type === 'block' ? fn.body.body : (Array.isArray(fn.body) ? fn.body : [fn.body]);
    for (const s of body || []) {
      if (T.term.v) break;
      if (s.type === 'return') {
        ret = s.expr ? compExpr(s.expr, T) : float(0);
        T.term.v = true;
      } else {
        compStmt(s, T);
      }
    }
  } finally {
    T.scope = savedScope;
    T.term = savedTerm;
    T.inFunc = savedInFunc;
    T.stack.delete(name);
  }
  return ret;
}

// —— 校验遍：与编译同一套规则，但不建图（建图惰性，编译期错误必须提前拦）——
// VC = { scope:Set, prog, visiting:Set, loopDepth:number }

function validateFuncCall(name, args, VC) {
  const fn = VC.prog && VC.prog.functions && VC.prog.functions.get(name);
  if (!fn) return unsupported('内建 ' + name + ' 暂无 GPU 实现');
  if (VC.visiting.has(name)) return unsupported('递归调用 ' + name + ' 暂不支持');
  VC.visiting.add(name);
  try {
    const inner = new Set(VC.scope);
    for (const p of fn.params || []) inner.add(p);
    const saved = VC.scope;
    VC.scope = inner;
    const body = fn.body && fn.body.type === 'block' ? fn.body.body : (Array.isArray(fn.body) ? fn.body : [fn.body]);
    for (const s of body || []) {
      if (s.type === 'return') {
        if (s.expr) validateExpr(s.expr, VC);
      } else {
        validateStmt(s, VC);
      }
    }
    VC.scope = saved;
  } finally {
    VC.visiting.delete(name);
  }
}

function validateExpr(e, VC) {
  const scope = VC.scope;
  if (e.type === 'num' || e.type === 'bool') return;
  if (e.type === 'var') {
    if (!scope.has(e.name)) return unsupported('全局变量 ' + e.name + ' 在 GPU 段暂不支持');
    return;
  }
  if (e.type === 'array') {
    if (e.items.length < 2 || e.items.length > 4) return unsupported('数组字面量只支持 2/3/4 元');
    for (const x of e.items) validateExpr(x, VC);
    return;
  }
  if (e.type === 'unary') {
    if (e.op !== '-' && e.op !== '+' && e.op !== '!') return unsupported('一元运算符 ' + e.op);
    validateExpr(e.operand, VC);
    return;
  }
  if (e.type === 'binary') {
    const ops = new Set(['+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>=', '&&', '||']);
    if (!ops.has(e.op)) return unsupported('二元运算符 ' + e.op);
    validateExpr(e.left, VC);
    validateExpr(e.right, VC);
    return;
  }
  if (e.type === 'ternary') {
    validateExpr(e.cond, VC);
    validateExpr(e.thenExpr, VC);
    validateExpr(e.elseExpr, VC);
    return;
  }
  if (e.type === 'comp') {
    const tgt = e.target;
    if (tgt.type === 'member') { validateMember(tgt, VC.custom); if (!SWIZZLE[e.comp]) return unsupported('分量 ' + e.comp); return; }
    if (tgt.type === 'var' && tgt.name === 'this') return unsupported('this 只读字段里没有 ' + e.comp);
    if (tgt.type === 'var' && tgt.name === 'p') {
      if (VC.custom && VC.custom.has(e.comp)) return;   // 裸分量按自定义字段（spec §3）
      return unsupported('不支持的粒子字段 p.' + e.comp);
    }
    if (tgt.type !== 'var' || !scope.has(tgt.name)) return unsupported('分量访问目标暂不支持');
    if (!SWIZZLE[e.comp]) return unsupported('分量 ' + e.comp);
    return;
  }
  if (e.type === 'member') { validateMember(e, VC.custom); return; }
  if (e.type === 'index') { validateExpr(e.target, VC); validateExpr(e.index, VC); return; }
  if (e.type === 'call') {
    const c = e.callee;
    if (c.type === 'var') {
      if (TSL_BUILTIN_KEYS.has(c.name)) {
        for (const a of e.args || []) validateExpr(a, VC);
        return;
      }
      validateFuncCall(c.name, e.args || [], VC);
      return;
    }
    if (c.type === 'member') {
      if (!TSL_METHOD_KEYS.has(c.field)) return unsupported('方法 ' + c.field + ' 暂无 GPU 实现');
      validateExpr(c.object, VC);
      for (const a of e.args || []) validateExpr(a, VC);
      return;
    }
    return unsupported('调用形式暂不支持');
  }
  return unsupported('表达式 ' + (e.type || '?') + ' 暂不支持');
}

function validateMember(m, custom) {
  const obj = m.object;
  if (obj.type === 'var' && obj.name === 'this') {
    if (m.field !== 'time') return unsupported('this.' + m.field + ' 暂不支持（this 只读且仅 time 可用）');
    return;
  }
  if (obj.type === 'var' && obj.name === 'p') {
    if (FIELD_VEC[m.field] || FIELD_SCALAR[m.field] != null || FIELD_COMP[m.field] != null || FIELD_RO[m.field] != null) return;
    if (custom && custom.has(m.field)) return;
    return unsupported('不支持的粒子字段 p.' + m.field);
  }
  unsupported('成员访问 ' + m.field + ' 暂不支持');
}

function validateTarget(t, scope, custom) {
  if (t.type === 'comp') {
    const tgt = t.target;
    if (tgt.type === 'member') { validateMember(tgt, custom); if (!SWIZZLE[t.comp]) return unsupported('分量 ' + t.comp); return; }
    if (tgt.type === 'var' && tgt.name === 'this') return unsupported('this 只读');
    if (tgt.type === 'var' && tgt.name === 'p') {
      if (custom && custom.has(t.comp)) return;
      return unsupported('不支持的粒子字段 p.' + t.comp);
    }
    if (tgt.type !== 'var' || !scope.has(tgt.name)) return unsupported('写入目标暂不支持');
    if (!SWIZZLE[t.comp]) return unsupported('分量 ' + t.comp);
    return;
  }
  if (t.type === 'member') {
    if (t.object.type === 'var' && t.object.name === 'p') {
      if (FIELD_RO[t.field] != null) return unsupported('p.' + t.field + ' 是只读字段');
      validateMember(t, custom);
      return;
    }
    return unsupported('写入目标 ' + t.field + ' 暂不支持（this 只读）');
  }
  if (t.type === 'var') {
    if (!scope.has(t.name)) return unsupported('写入全局变量 ' + t.name + ' 暂不支持');
    return;
  }
  unsupported('赋值目标 ' + (t.type || '?') + ' 暂不支持');
}

function validateStmt(s, VC) {
  if (s.type === 'block') { for (const x of s.body || []) validateStmt(x, VC); return; }
  if (s.type === 'declare') {
    for (const d of s.decls || []) {
      if (d.init) validateExpr(d.init, VC);
      VC.scope.add(d.name);
    }
    return;
  }
  if (s.type === 'assign') { validateTarget(s.target, VC.scope, VC.custom); validateExpr(s.value, VC); return; }
  if (s.type === 'expr') { validateExpr(s.expr, VC); return; }
  if (s.type === 'if') {
    validateExpr(s.cond, VC);
    validateStmt(s.then, VC);
    if (s.els) validateStmt(s.els, VC);
    return;
  }
  if (s.type === 'while') {
    validateExpr(s.cond, VC);
    VC.loopDepth++;
    validateStmt(s.body, VC);
    VC.loopDepth--;
    return;
  }
  if (s.type === 'for') {
    if (s.init) validateStmt(s.init, VC);
    validateExpr(s.cond, VC);
    VC.loopDepth++;
    validateStmt(s.body, VC);
    VC.loopDepth--;
    if (s.inc) validateStmt(s.inc, VC);
    return;
  }
  if (s.type === 'break' || s.type === 'continue') return;
  if (s.type === 'return') {
    if (VC.loopDepth > 0) return unsupported('循环内 return 暂不支持');
    return;
  }
  unsupported('语句 ' + (s.type || '?') + ' 暂不支持');
}

// 对象级语句是否可内联进逐粒子体（纯计算才安全；其余交给免同步段）
function isParticleLoop(s) {
  return s.type === 'forof'
    && s.iter && s.iter.type === 'member'
    && s.iter.object && s.iter.object.type === 'var' && s.iter.object.name === 'this'
    && s.iter.field === 'particles';
}

/**
 * 编译手写脚本的 process 为 TSL compute（逐粒子一遍跑完对象级纯计算 + 全部粒子循环）。
 * @param {string} source 脚本源码
 * @param {{cap?:number}} [opts] cap 为粒子缓冲上限（默认 20000）
 * @returns {{ok:boolean, reason?:string, computeFn?:object, attr?:object, time?:object, cap?:number, mixedFree?:boolean, stride?:number, custom?:Map<string,number>}}
 */
export function compileScriptProcessTSL(source, opts = {}) {
  const cap = Math.max(1, (Number(opts.cap) | 0) || 20000);
  let prog;
  try { prog = parseProgram(String(source || '')); }
  catch (e) { return { ok: false, reason: '脚本语法错误：' + String(e && e.message ? e.message : e) }; }
  // 编译器自己的校验遍是唯一闸门（比判定器更精确：判定器不知道字段白名单/全局/内建实现表，
  // 不能当门用）。判定器只用来做「对象级语句的免同步分块」。
  const body = prog.process.type === 'func' ? prog.process.body : prog.process;
  const stmts = Array.isArray(body) ? body : (body && body.body) || [];
  // 结构：对象级语句（GPU 可编译的内联；其余为免同步段，由调用方用 VM cap=0 每帧代跑）+ 粒子循环
  if (!stmts.some(isParticleLoop)) return { ok: false, reason: 'process 里没有 for (const p of this.particles) 循环，无法逐粒子编译' };
  const lifted = [];
  const freeStmts = [];
  const loops = [];
  for (const s of stmts) {
    if (isParticleLoop(s)) loops.push(s);
    else if (classifyStmt(s, 'process').gpu) lifted.push(s);
    else if (touchesParticles(s)) {
      return { ok: false, reason: '对象级 CPU 语句触碰粒子，暂不支持（' + (s.type || '?') + '）' };
    } else {
      freeStmts.push(s);
    }
  }
  // 循环体必须全 GPU：逐粒子 CPU 语句既不能内联，也不能由对象级 VM 代跑
  for (const lp of loops) {
    const bodyStmts = Array.isArray(lp.body) ? lp.body : (lp.body && lp.body.body) || [];
    for (const s of bodyStmts) {
      const r = classifyStmt(s, 'process');
      if (!r.gpu) return { ok: false, reason: '循环体内含 CPU 语句（' + (r.reason || s.type) + '），回退 VM' };
    }
  }
  // 自定义粒子字段注册：p.<名> 按首次出现顺序分配槽（最多 CUSTOM_FIELDS_MAX 个）
  const custom = new Map();
  const scanStmts = (list) => {
    for (const s of list || []) {
      if (!s || typeof s !== 'object') continue;
      if (s.type === 'member' && s.object && s.object.type === 'var' && s.object.name === 'p'
        && !(FIELD_VEC[s.field] || FIELD_SCALAR[s.field] != null || FIELD_COMP[s.field] != null || FIELD_RO[s.field] != null)) {
        if (!custom.has(s.field)) {
          if (custom.size >= CUSTOM_FIELDS_MAX) return unsupported('自定义字段超过 ' + CUSTOM_FIELDS_MAX + ' 个（' + s.field + '）');
          custom.set(s.field, CUSTOM_FIELD_BASE + custom.size);
        }
      }
      if (s.type === 'comp' && s.target && s.target.type === 'var' && s.target.name === 'p'
        && !(FIELD_COMP[s.comp] != null)) {
        if (!custom.has(s.comp)) {
          if (custom.size >= CUSTOM_FIELDS_MAX) return unsupported('自定义字段超过 ' + CUSTOM_FIELDS_MAX + ' 个（' + s.comp + '）');
          custom.set(s.comp, CUSTOM_FIELD_BASE + custom.size);
        }
      }
      for (const k of Object.keys(s)) {
        const v = s[k];
        if (Array.isArray(v)) scanStmts(v);
        else if (v && typeof v === 'object' && v !== s) scanStmts([v]);
      }
    }
  };
  try { scanStmts(stmts); }
  catch (e) { return { ok: false, reason: '编译失败：' + String(e && e.message ? e.message : e) }; }
  const stride = CUSTOM_FIELD_BASE + custom.size;
  const attr = new THREE.StorageBufferAttribute(new Float32Array(cap * stride), 1);
  const particles = storage(attr, 'float', cap * stride);
  const timeN = uniform(0);
  // 校验遍：编译期抓全部「不支持」项（建图是惰性的，错误必须在这里提前拦下）
  try {
    const VC = { scope: new Set(), prog, visiting: new Set(), loopDepth: 0, custom };
    for (const s of lifted) validateStmt(s, VC);
    for (const lp of loops) validateStmt(lp.body, VC);
  } catch (e) {
    return { ok: false, reason: '编译失败：' + String(e && e.message ? e.message : e) };
  }
  const computeFn = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(cap), () => {
      const R = (off) => particles.element(idx.mul(uint(stride)).add(uint(off)));
      const W = (off) => particles.element(idx.mul(uint(stride)).add(uint(off)));
      const T = { R, W, timeN, scope: new Map(), prog, stack: new Set(), inFunc: false, term: null, custom, stride };
      for (const s of lifted) compStmt(s, T);
      for (const lp of loops) compStmt(lp.body, T);
    });
  })().compute(cap);
  return { ok: true, computeFn, attr, time: timeN, cap, mixedFree: freeStmts.length > 0, stride, custom };
}