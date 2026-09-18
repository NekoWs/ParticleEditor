// 手写脚本 process → TSL compute（P2 混合编译的 GPU 段编译器，第一刀）。
// 覆盖：num/bool 字面量、数组(vec)、局部变量、this 粒子字段读写、分量/下标、四则/比较/逻辑/三元、
// if/while/for、break/continue、白名单内建（sin/cos/.../min/max/mod/clamp/smoothstep/step/mix/norm/vec2/3/4/float/int/dot/length）。
// 不支持（如实回退 CPU，调用方明示）：noise/fbm/rand/ease 等未实现内建、自定义函数调用、字符串/lambda/obj/apply/when、
// forof this.particles、this.spawn/kill、未知粒子字段/全局变量读写、return 提前退出、setup/tick 阶段（setup 一次性上传后续轮补）。
// 编译失败返回 { ok:false, reason }——不悄悄降级。
// TSL 节点是 Proxy 构造的，文件级压掉 WebStorm 对 .assign/.lessThan 等的误报。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures

import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Break, Continue, storage, instanceIndex, uniform, vec2, vec3, vec4,
  sin, cos, tan, asin, acos, atan, sqrt, abs, sign, exp, log, floor, ceil, round, fract, pow,
  min, max, mod, clamp, smoothstep, step, mix, length, dot, normalize, float, int, uint, select,
} from 'three/tsl';
import { parseProgram } from './parser.js';
import { analyzeScriptGpu } from './gpu-subset.js';
import { PARTICLE_FIELDS, PARTICLE_FIELD_COUNT } from './emit-wgsl.js';

const F = PARTICLE_FIELDS;
const FIELD_COMP = { x: F.px, y: F.py, z: F.pz };
const FIELD_VEC = {
  position: { off: F.px, dim: 3 },
  velocity: { off: F.vx, dim: 3 },
  color: { off: F.cr, dim: 4 },
};
const FIELD_SCALAR = { scale: F.scale, life: F.life, glow: F.glow, light: F.light };
const SWIZZLE = { x: 'x', y: 'y', z: 'z', r: 'x', g: 'y', b: 'z', a: 'w' };

// 内建 → TSL 实现（只列已实现的；未列出的内建调用即「不支持」）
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

const unsupported = (msg) => { throw new Error(msg); };

// 读粒子字段：this.x/y/z 是位置分量；this.time 读时间 uniform
function readField(name, T) {
  if (name === 'time') return T.timeN;
  if (FIELD_SCALAR[name] != null) return T.R(FIELD_SCALAR[name]);
  if (FIELD_COMP[name] != null) return T.R(FIELD_COMP[name]);
  const v = FIELD_VEC[name];
  if (v) {
    return v.dim === 3
      ? vec3(T.R(v.off), T.R(v.off + 1), T.R(v.off + 2))
      : vec4(T.R(v.off), T.R(v.off + 1), T.R(v.off + 2), T.R(v.off + 3));
  }
  return unsupported('不支持的粒子字段 this.' + name);
}

function writeField(name, node, T) {
  if (FIELD_SCALAR[name] != null) { T.W(FIELD_SCALAR[name]).assign(node); return; }
  if (FIELD_COMP[name] != null) { T.W(FIELD_COMP[name]).assign(node); return; }
  const v = FIELD_VEC[name];
  if (v) {
    for (let i = 0; i < v.dim; i++) T.W(v.off + i).assign(node.element(uint(i)));
    return;
  }
  unsupported('不支持的粒子字段 this.' + name);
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
    if (e.target.type === 'var' && e.target.name === 'this') return readField(e.comp, T);
    const base = compExpr(e.target, T);
    const sw = SWIZZLE[e.comp];
    if (!sw) return unsupported('分量 ' + e.comp);
    return base[sw];
  }
  if (e.type === 'member') {
    if (e.object.type === 'var' && e.object.name === 'this') return readField(e.field, T);
    return unsupported('成员访问 ' + e.field);
  }
  if (e.type === 'index') {
    const base = compExpr(e.target, T);
    return base.element(uint(compExpr(e.index, T)));
  }
  if (e.type === 'call') {
    const c = e.callee;
    if (c.type === 'var') {
      const impl = BUILTINS[c.name];
      if (!impl) return unsupported('内建 ' + c.name + ' 暂无 GPU 实现');
      return impl((e.args || []).map((x) => compExpr(x, T)));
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

function writeTarget(target, node, T) {
  if (target.type === 'comp') {
    if (target.target.type === 'var' && target.target.name === 'this') { writeField(target.comp, node, T); return; }
    const base = compExpr(target.target, T);
    const sw = SWIZZLE[target.comp];
    if (!sw) return unsupported('写入分量 ' + target.comp);
    base[sw].assign(node);
    return;
  }
  if (target.type === 'member' && target.object.type === 'var' && target.object.name === 'this') {
    writeField(target.field, node, T);
    return;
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
  if (s.type === 'forof') return unsupported('forof this.particles 需动态计数，暂不支持');
  if (s.type === 'return') return unsupported('return 提前退出暂不支持');
  unsupported('语句 ' + (s.type || '?') + ' 暂不支持');
}

// 校验遍：与 compExpr/compStmt 同一套规则，但不建 TSL 图（If/Loop 只能在 Fn 构建上下文里建，
// 而 Fn 体是惰性的，编译期跑不了）。先跑校验保证「过检即不抛」，再把同一份语句交给惰性建图。
const TSL_BUILTIN_KEYS = new Set(Object.keys(BUILTINS));
const TSL_METHOD_KEYS = new Set(['normalize', 'length', 'dot']);

function validateExpr(e, scope) {
  if (e.type === 'num' || e.type === 'bool') return;
  if (e.type === 'var') {
    if (!scope.has(e.name)) return unsupported('全局变量 ' + e.name + ' 在 GPU 段暂不支持');
    return;
  }
  if (e.type === 'array') {
    if (e.items.length < 2 || e.items.length > 4) return unsupported('数组字面量只支持 2/3/4 元');
    for (const x of e.items) validateExpr(x, scope);
    return;
  }
  if (e.type === 'unary') {
    if (e.op !== '-' && e.op !== '+' && e.op !== '!') return unsupported('一元运算符 ' + e.op);
    validateExpr(e.operand, scope);
    return;
  }
  if (e.type === 'binary') {
    const ops = new Set(['+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>=', '&&', '||']);
    if (!ops.has(e.op)) return unsupported('二元运算符 ' + e.op);
    validateExpr(e.left, scope);
    validateExpr(e.right, scope);
    return;
  }
  if (e.type === 'ternary') {
    validateExpr(e.cond, scope);
    validateExpr(e.thenExpr, scope);
    validateExpr(e.elseExpr, scope);
    return;
  }
  if (e.type === 'comp') {
    if (e.target.type === 'var' && e.target.name === 'this') {
      if (!(FIELD_COMP[e.comp] != null || FIELD_VEC[e.comp] || FIELD_SCALAR[e.comp] != null || e.comp === 'time')) {
        return unsupported('不支持的粒子字段 this.' + e.comp);
      }
      return;
    }
    if (e.target.type !== 'var' || !scope.has(e.target.name)) return unsupported('分量访问目标暂不支持');
    if (!SWIZZLE[e.comp]) return unsupported('分量 ' + e.comp);
    return;
  }
  if (e.type === 'member') {
    if (e.object.type === 'var' && e.object.name === 'this') {
      if (!(FIELD_VEC[e.field] || FIELD_SCALAR[e.field] != null || e.field === 'time')) return unsupported('不支持的粒子字段 this.' + e.field);
      return;
    }
    return unsupported('成员访问 ' + e.field + ' 暂不支持');
  }
  if (e.type === 'index') {
    validateExpr(e.target, scope);
    validateExpr(e.index, scope);
    return;
  }
  if (e.type === 'call') {
    const c = e.callee;
    if (c.type === 'var') {
      if (TSL_BUILTIN_KEYS.has(c.name)) {
        for (const a of e.args || []) validateExpr(a, scope);
        return;
      }
      return unsupported('内建 ' + c.name + ' 暂无 GPU 实现');
    }
    if (c.type === 'member') {
      if (!TSL_METHOD_KEYS.has(c.field)) return unsupported('方法 ' + c.field + ' 暂无 GPU 实现');
      validateExpr(c.object, scope);
      for (const a of e.args || []) validateExpr(a, scope);
      return;
    }
    return unsupported('调用形式暂不支持');
  }
  return unsupported('表达式 ' + (e.type || '?') + ' 暂不支持');
}

function validateTarget(t, scope) {
  if (t.type === 'comp') {
    if (t.target.type === 'var' && t.target.name === 'this') {
      if (!(FIELD_COMP[t.comp] != null || FIELD_VEC[t.comp] || FIELD_SCALAR[t.comp] != null)) {
        return unsupported('不支持的粒子字段 this.' + t.comp);
      }
      return;
    }
    if (t.target.type !== 'var' || !scope.has(t.target.name)) return unsupported('写入目标暂不支持');
    if (!SWIZZLE[t.comp]) return unsupported('分量 ' + t.comp);
    return;
  }
  if (t.type === 'member' && t.object.type === 'var' && t.object.name === 'this') {
    if (!(FIELD_VEC[t.field] || FIELD_SCALAR[t.field] != null)) return unsupported('不支持的粒子字段 this.' + t.field);
    return;
  }
  if (t.type === 'var') {
    if (!scope.has(t.name)) return unsupported('写入全局变量 ' + t.name + ' 暂不支持');
    return;
  }
  unsupported('赋值目标 ' + (t.type || '?') + ' 暂不支持');
}

function validateStmt(s, scope) {
  if (s.type === 'block') { for (const x of s.body || []) validateStmt(x, scope); return; }
  if (s.type === 'declare') {
    for (const d of s.decls || []) {
      if (d.init) validateExpr(d.init, scope);
      scope.add(d.name);
    }
    return;
  }
  if (s.type === 'assign') { validateTarget(s.target, scope); validateExpr(s.value, scope); return; }
  if (s.type === 'expr') { validateExpr(s.expr, scope); return; }
  if (s.type === 'if') {
    validateExpr(s.cond, scope);
    validateStmt(s.then, scope);
    if (s.els) validateStmt(s.els, scope);
    return;
  }
  if (s.type === 'while') { validateExpr(s.cond, scope); validateStmt(s.body, scope); return; }
  if (s.type === 'for') {
    if (s.init) validateStmt(s.init, scope);
    validateExpr(s.cond, scope);
    validateStmt(s.body, scope);
    if (s.inc) validateStmt(s.inc, scope);
    return;
  }
  if (s.type === 'break' || s.type === 'continue') return;
  if (s.type === 'forof') return unsupported('forof this.particles 需动态计数，暂不支持');
  if (s.type === 'return') return unsupported('return 提前退出暂不支持');
  unsupported('语句 ' + (s.type || '?') + ' 暂不支持');
}

/**
 * 编译手写脚本的 process 为 TSL compute（GPU 段编译器）。
 * @param {string} source 脚本源码
 * @param {{cap?:number}} [opts] cap 为粒子缓冲上限（默认 20000）
 * @returns {{ok:boolean, reason?:string, computeFn?:object, attr?:object, time?:object, cap?:number}}
 */
export function compileScriptProcessTSL(source, opts = {}) {
  const cap = Math.max(1, (Number(opts.cap) | 0) || 20000);
  let prog;
  try { prog = parseProgram(String(source || '')); }
  catch (e) { return { ok: false, reason: '脚本语法错误：' + String(e && e.message ? e.message : e) }; }
  const analysis = analyzeScriptGpu(String(source || ''));
  const proc = analysis.phases.process;
  if (proc.plan === 'cpu-fallback') {
    const seg = (proc.segments || []).find((x) => x.kind === 'cpu-sync');
    return { ok: false, reason: 'process 含不可 GPU 的段：' + (seg ? seg.firstReason : '') };
  }
  if (proc.plan === 'mixed-free') return { ok: false, reason: '免同步段运行时回传未实现（后续轮补）' };
  const attr = new THREE.StorageBufferAttribute(new Float32Array(cap * PARTICLE_FIELD_COUNT), 1);
  const particles = storage(attr, 'float', cap * PARTICLE_FIELD_COUNT);
  const timeN = uniform(0);
  // process 在 AST 里是 func 节点，解到函数体块
  const body = prog.process.type === 'func' ? prog.process.body : prog.process;
  // 校验遍：编译期抓全部「不支持」项（建图是惰性的，错误必须在这里提前拦下）
  try { validateStmt(body, new Set()); }
  catch (e) { return { ok: false, reason: '编译失败：' + String(e && e.message ? e.message : e) }; }
  const computeFn = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(cap), () => {
      const R = (off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
      const W = (off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
      const T = { R, W, timeN, scope: new Map() };
      compStmt(body, T);
    });
  })().compute(cap);
  return { ok: true, computeFn, attr, time: timeN, cap };
}