// 手写脚本 → GPU 可编译性分析（P2 地基）。
// 把脚本按「GPU 语句 / CPU 语句」分块；CPU 语句再分两类：
//   free —— 不碰粒子本地状态（只算全局/对象级小数据），CPU 算完当 uniform 回传，无 readback；
//   sync —— 逐粒子读写，必须 GPU↔CPU 同步；tick/process 里出现 sync 就整段回退 CPU（并明示）。
// 判定宁严勿松：拿不准一律归 CPU（假阴只慢，假阳会把画面画错）。
// 注意：**编译决策的唯一闸门是 script-tsl 的校验遍**（它知道字段白名单/全局/内建实现表）；
// 本模块只负责「免同步分块」与信息性 plan，plan 不直接决定编译成败。

import { parseProgram } from './parser.js';
import { BUILTIN_FUNCTIONS } from './lexical.js';
// 副作用导入：内建函数表由 script-lang 模块顶层 builtin() 调用填充
import './script-lang.js';
import { VEC_METHODS } from './vec.js';
import { COLOR_METHODS } from './color.js';

// 语句/表达式类型白名单（不在名单里的一律 CPU）
const GPU_STMT = new Set(['declare', 'if', 'while', 'for', 'forof', 'do', 'return', 'break', 'continue', 'assign', 'block', 'expr']);
const GPU_EXPR = new Set(['num', 'bool', 'var', 'index', 'member', 'comp', 'call', 'unary', 'binary', 'ternary', 'array']);
// 明确不可 GPU 化：字符串（GPU 无字符串）、lambda/obj（动态值）、apply/when（动态派发/暂未译）
const CPU_EXPR = new Set(['str', 'lambda', 'obj', 'apply', 'whenexpr']);
const CPU_STMT = new Set(['whenstmt']);

const BUILTIN_NAMES = new Set(Object.keys(BUILTIN_FUNCTIONS || {}));
const METHOD_NAMES = new Set([...Object.keys(VEC_METHODS || {}), ...Object.keys(COLOR_METHODS || {})]);

/** 表达式是否可 GPU 化 */
export function classifyExpr(e) {
  if (!e || typeof e !== 'object') return { gpu: false, reason: 'empty' };
  if (CPU_EXPR.has(e.type)) return { gpu: false, reason: e.type };
  if (!GPU_EXPR.has(e.type)) return { gpu: false, reason: 'unknown:' + e.type };
  if (e.type === 'num' || e.type === 'bool') return { gpu: true };
  if (e.type === 'var') return { gpu: true };
  if (e.type === 'array') {
    for (const it of e.items || []) {
      const r = classifyExpr(it);
      if (!r.gpu) return { gpu: false, reason: 'array item: ' + r.reason };
    }
    return { gpu: true };
  }
  if (e.type === 'unary') return classifyExpr(e.operand);
  if (e.type === 'binary') {
    const a = classifyExpr(e.left), b = classifyExpr(e.right);
    if (!a.gpu) return { gpu: false, reason: 'binary left: ' + a.reason };
    if (!b.gpu) return { gpu: false, reason: 'binary right: ' + b.reason };
    return { gpu: true };
  }
  if (e.type === 'ternary') {
    for (const k of ['cond', 'thenExpr', 'elseExpr']) {
      const r = classifyExpr(e[k]);
      if (!r.gpu) return { gpu: false, reason: 'ternary: ' + r.reason };
    }
    return { gpu: true };
  }
  if (e.type === 'index') {
    const a = classifyExpr(e.target), b = classifyExpr(e.index);
    if (!a.gpu) return { gpu: false, reason: 'index target: ' + a.reason };
    if (!b.gpu) return { gpu: false, reason: 'index: ' + b.reason };
    return { gpu: true };
  }
  if (e.type === 'member' || e.type === 'comp') return classifyExpr(e.object || e.target);
  if (e.type === 'call') {
    // 实参里出现 lambda → 动态派发，CPU
    for (const a of e.args || []) {
      if (a && a.type === 'lambda') return { gpu: false, reason: 'call with lambda' };
      const r = classifyExpr(a);
      if (!r.gpu) return { gpu: false, reason: 'call arg: ' + r.reason };
    }
    const c = e.callee;
    if (c && c.type === 'var') {
      if (BUILTIN_NAMES.has(c.name)) return { gpu: true };
      // 自定义函数：按可内联处理，但函数体可能不可 GPU——由 analyzeProgram 的 functions 递归判
      return { gpu: true, custom: c.name };
    }
    if (c && c.type === 'member') {
      const obj = c.object;
      if (obj && obj.type === 'var' && obj.name === 'this') return { gpu: false, reason: 'this.* 调用（spawn/kill 等）' };
      if (METHOD_NAMES.has(c.field)) return classifyExpr(obj);
      return { gpu: false, reason: 'member call: ' + c.field };
    }
    return { gpu: false, reason: 'call callee ' + (c ? c.type : '?') };
  }
  return { gpu: false, reason: 'unhandled:' + e.type };
}

/** 语句是否可 GPU 化（含子语句递归） */
export function classifyStmt(s, phase) {
  if (!s || typeof s !== 'object') return { gpu: false, reason: 'empty' };
  if (CPU_STMT.has(s.type)) return { gpu: false, reason: s.type };
  if (!GPU_STMT.has(s.type)) return { gpu: false, reason: 'unknown:' + s.type };
  const expr = (n) => {
    if (n == null) return { gpu: true };
    const r = classifyExpr(n);
    return r.gpu ? r : { gpu: false, reason: r.reason };
  };
  const stmts = (list) => {
    for (const x of list || []) {
      const r = classifyStmt(x, phase);
      if (!r.gpu) return { gpu: false, reason: r.reason };
    }
    return { gpu: true };
  };
  if (s.type === 'declare') {
    for (const d of s.decls || []) {
      const r = expr(d.init);
      if (!r.gpu) return { gpu: false, reason: 'declare init: ' + r.reason };
    }
    return { gpu: true };
  }
  if (s.type === 'assign') {
    const a = classifyExpr(s.target), b = expr(s.value);
    if (!a.gpu) return { gpu: false, reason: 'assign target: ' + a.reason };
    if (!b.gpu) return { gpu: false, reason: 'assign value: ' + b.reason };
    return { gpu: true };
  }
  if (s.type === 'if') {
    const c = expr(s.cond);
    if (!c.gpu) return { gpu: false, reason: 'if cond: ' + c.reason };
    const t = stmts(s.then ? [s.then] : []);
    if (!t.gpu) return t;
    if (s.els) return stmts([s.els]);
    return { gpu: true };
  }
  if (s.type === 'while' || s.type === 'for' || s.type === 'do') {
    const c = expr(s.cond);
    if (!c.gpu) return { gpu: false, reason: 'loop cond: ' + c.reason };
    return stmts([s.body]);
  }
  if (s.type === 'forof') {
    const c = expr(s.iter);
    if (!c.gpu) return { gpu: false, reason: 'forof iter: ' + c.reason };
    return stmts([s.body]);
  }
  if (s.type === 'return') return expr(s.expr);
  if (s.type === 'break' || s.type === 'continue') return { gpu: true };
  if (s.type === 'block') return stmts(s.body);
  if (s.type === 'expr') return expr(s.expr);
  return { gpu: false, reason: 'unhandled:' + s.type };
}

// CPU 语句是否触碰粒子本地状态（this/p 字段、spawn/kill）：触碰 → sync，否则 free。
// 未知节点一律当触碰处理（宁严勿松：误判成 free 会把粒子字段写错，误判成 sync 只是慢）。
export function touchesParticles(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'num' || node.type === 'bool' || node.type === 'str' || node.type === 'var' || node.type === 'array') return false;
  if (node.type === 'member' || node.type === 'comp') {
    const obj = node.object || node.target;
    if (obj && obj.type === 'var' && (obj.name === 'this' || obj.name === 'p')) return true;
    return touchesParticles(obj);
  }
  if (node.type === 'call') {
    if (node.callee && node.callee.type === 'member' && node.callee.object && node.callee.object.type === 'var' && node.callee.object.name === 'this') return true;
    if (node.callee && node.callee.type === 'member' && node.callee.field === 'apply') return true;
    return (node.callee && touchesParticles(node.callee)) || (node.args || []).some(touchesParticles);
  }
  if (node.type === 'index') return touchesParticles(node.target) || touchesParticles(node.index);
  if (node.type === 'unary') return touchesParticles(node.operand);
  if (node.type === 'binary') return touchesParticles(node.left) || touchesParticles(node.right);
  if (node.type === 'ternary') return touchesParticles(node.cond) || touchesParticles(node.thenExpr) || touchesParticles(node.elseExpr);
  if (node.type === 'assign') return touchesParticles(node.target) || touchesParticles(node.value);
  if (node.type === 'declare') return (node.decls || []).some(d => touchesParticles(d.init));
  if (node.type === 'if') return touchesParticles(node.cond) || touchesParticles(node.then) || touchesParticles(node.els);
  if (node.type === 'while' || node.type === 'for' || node.type === 'do') return touchesParticles(node.cond) || touchesParticles(node.body);
  if (node.type === 'forof') return touchesParticles(node.iter) || touchesParticles(node.body);
  if (node.type === 'block') return (node.body || []).some(touchesParticles);
  if (node.type === 'expr') return touchesParticles(node.expr);
  if (node.type === 'return') return touchesParticles(node.expr);
  if (node.type === 'whenstmt' || node.type === 'whenexpr') {
    if (touchesParticles(node.subject)) return true;
    if ((node.cases || []).some((c) => touchesParticles(c.body) || touchesParticles(c.expr) || touchesParticles(c.label))) return true;
    return touchesParticles(node.els);
  }
  return true;   // 未知节点类型：保守按「触碰」算
}

/** 一个阶段（setup/tick/process）的分块结果 */
function analyzePhase(phaseBody, phaseName) {
  // 阶段在 AST 里是 func 节点：{ type:'func', params, body: block }；容错各种形态
  let node = phaseBody;
  if (node && node.type === 'func') node = node.body;
  const body = Array.isArray(node) ? node : (node && node.body) || [];
  const segments = [];
  let cur = null;
  for (const s of body) {
    const r = classifyStmt(s, phaseName);
    const free = !r.gpu && !touchesParticles(s);
    const kind = r.gpu ? 'gpu' : (free ? 'cpu-free' : 'cpu-sync');
    if (cur && cur.kind === kind) cur.stmts.push(s);
    else { cur = { kind, stmts: [s], firstReason: r.reason || '' }; segments.push(cur); }
  }
  const cpuSync = segments.filter(x => x.kind === 'cpu-sync').length;
  const cpuFree = segments.filter(x => x.kind === 'cpu-free').length;
  // setup 里的 sync 也是一次性的：不触发整段回退
  const plan = cpuSync > 0 && phaseName !== 'setup' ? 'cpu-fallback' : (cpuSync + cpuFree > 0 ? 'mixed-free' : 'gpu');
  return { segments: segments.map(x => ({ kind: x.kind, count: x.stmts.length, firstReason: x.firstReason })), plan };
}

/**
 * 分析一个手写脚本：每个阶段的 GPU 计划。
 * @param {string} source 脚本源码
 * @returns {{phases:object, overall:string}} phases.setup/tick/process 各含 { segments, plan }
 */
export function analyzeScriptGpu(source) {
  const prog = parseProgram(String(source || '').trim() ? source : '');
  const phases = {};
  for (const name of ['setup', 'tick', 'process']) {
    phases[name] = prog[name] ? analyzePhase(prog[name], name) : { segments: [], plan: 'absent' };
  }
  const plans = [phases.setup.plan, phases.tick.plan, phases.process.plan];
  const overall = plans.includes('cpu-fallback') ? 'cpu-fallback' : (plans.every(p => p === 'gpu' || p === 'absent') ? 'gpu' : 'mixed-free');
  return { phases, overall };
}