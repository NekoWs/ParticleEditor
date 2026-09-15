// 已注册的图节点：一条链上「几何 → 点云 → 属性 → 输出」的每一步都是一个算子。
// 命名与签名是**跨端契约**（设计依据 docs/editor-v18-design.md §5.2）：
//   - 每个节点声明 `inputs` 的端口类型，连错类型在建立阶段就拒绝；
//   - `eval(inputs, params, ctx)` 只做纯计算，随机一律走 ctx.rand / hash；
//   - `compile(node, ctx)` 在**生成程序**里落成脚本片段（见 §6）。
//     `compile` 返回 null 表示「这个节点只在编辑器侧有几何意义，进不了程序」。

import { coerceCurve, isCurve } from './curves.js';
import { BEHAVIORS } from './emitters.js';

// —— 端口类型 ——
export const PORT_TYPES = ['geometry', 'points', 'scalar', 'vec3', 'color', 'selection', 'particles'];

// 节点的**编辑期归属**：决定它在面板/节点图的哪一段出现，以及默认接在谁后面。
export const NODE_KINDS = ['source', 'sample', 'modify', 'select', 'operate', 'emit', 'behavior', 'output'];

const registry = new Map();

/**
 * 注册一个图节点类型。
 *
 * @param {object} def
 * @param {string} def.id                 稳定标识，写进文件
 * @param {string} def.kind               见 NODE_KINDS
 * @param {string} def.label              i18n 键（i18n.js 会按原样返回缺键，便于早期开发）
 * @param {object} [def.inputs]           { 端口名: { type, optional?, multi? } }
 * @param {string} def.output             输出端口类型
 * @param {object} [def.params]           参数定义表，与 emitters.js 同格式
 * @param {function} def.eval             (inputs, params, ctx) => 值
 * @param {function} [def.compile]        (node, ctx) => 脚本片段 | null
 * @param {function} [def.summary]        (params) => 一行人类可读说明（面板与错误提示用）
 */
export function registerGraphNode(def) {
  if (!def || typeof def.id !== 'string' || !def.id) throw new Error('图节点必须有 id');
  if (!NODE_KINDS.includes(def.kind)) throw new Error(`图节点 ${def.id} 的 kind 非法: ${def.kind}`);
  if (typeof def.eval !== 'function') throw new Error(`图节点 ${def.id} 缺少 eval`);
  if (def.output && !PORT_TYPES.includes(def.output)) throw new Error(`图节点 ${def.id} 的输出类型非法: ${def.output}`);
  for (const [name, port] of Object.entries(def.inputs || {})) {
    if (!PORT_TYPES.includes(port.type)) throw new Error(`图节点 ${def.id} 的输入 ${name} 类型非法: ${port.type}`);
  }
  const prev = registry.get(def.id);
  registry.set(def.id, { params: {}, ...prev, ...def });
  return registry.get(def.id);
}

export function getGraphNode(id) { return registry.get(id) || null; }
export function hasGraphNode(id) { return registry.has(id); }
export function listGraphNodes() { return [...registry.values()]; }
export function graphNodesOfKind(kind) { return [...registry.values()].filter(d => d.kind === kind); }

// 测试用：清空注册表（浏览器与 Node 里都会重复注册，见 registerBuiltinGraphNodes 的幂等说明）
export function _resetGraphNodes() { registry.clear(); }

/** 节点参数的默认值（面板「加一个节点」时用它初始化） */
export function defaultNodeParams(typeId) {
  const def = registry.get(typeId);
  if (!def) return {};
  const out = {};
  for (const [k, d] of Object.entries(def.params || {})) out[k] = d.def;
  return out;
}

/**
 * 一个节点的参数键集。与物体参数同一套思路：
 * **只拒绝「写了但写错」**，缺键由 normalizeNodeParams 补齐——
 * 否则「用默认值建节点」这种最自然的调用会被校验挡住。
 */
export function acceptedNodeParamKeys(typeId) {
  const def = registry.get(typeId);
  if (!def) return [];
  return Object.keys(def.params || {});
}

/** 钳制并补齐参数：数值按 min/max 钳制、int 取整、enum 回退默认值 */
export function normalizeNodeParams(typeId, raw) {
  const def = registry.get(typeId);
  if (!def) return {};
  const out = {};
  for (const [k, d] of Object.entries(def.params || {})) {
    const v = raw && raw[k] !== undefined ? raw[k] : d.def;
    out[k] = coerceParamValue(v, d);
  }
  return out;
}

// 与 emitters.coerceNumParam 同规则；放在这里避免 graph 依赖 emitter 的内部实现细节。
// 曲线对象要透传（参数可以是时序曲线，见 core/curves.js）。
function coerceParamValue(value, d) {
  if (d.type === 'bool') return !!value;
  if (d.type === 'enum') return d.options.includes(value) ? value : d.def;
  // 参数袋（图元参数等）：原样透传，具体键由消费方校验
  if (d.type === 'bag') return value && typeof value === 'object' ? value : {};
  // 曲线：只钳制它的取值，别把曲线对象当成 NaN 抹成默认值（踩过）
  if (isCurve(value)) {
    const c = coerceCurve(value);
    const clamp = (v) => {
      let n = Number(v);
      if (!Number.isFinite(n)) n = d.def;
      if (d.int) n = Math.round(n);
      if (d.min != null) n = Math.max(d.min, n);
      if (d.max != null) n = Math.min(d.max, n);
      return n;
    };
    if (c.type === 'sine') return { type: 'sine', base: clamp(c.base), amp: clamp(c.amp), periodMs: c.periodMs, phase: c.phase };
    return { type: c.type, v: c.v, keys: c.keys ? c.keys.map(([t, v]) => [t, clamp(v)]) : undefined };
  }
  let n = Number(value);
  if (!Number.isFinite(n)) n = d.def;
  if (d.int) n = Math.round(n);
  if (d.min != null) n = Math.max(d.min, n);
  if (d.max != null) n = Math.min(d.max, n);
  return n;
}

/**
 * 校验参数：返回错误字符串数组（空数组 = 合法）。
 * 只挑「写了但非法」的键报错，缺键不算错。
 */
export function validateNodeParams(typeId, params) {
  const def = registry.get(typeId);
  if (!def) return [`未注册的图节点类型: ${typeId}`];
  const errors = [];
  for (const [k, v] of Object.entries(params || {})) {
    const d = (def.params || {})[k];
    if (!d) { errors.push(`未知参数: ${k}`); continue; }
    // 非数值型参数各有各的检查方式；**不能一律按数值判**——
    // 早先漏了 bool/bag，于是 'box' 被判成「不是数值」，图元节点永远建不起来。
    if (d.type === 'bool') continue;
    if (d.type === 'bag') {
      // 参数袋（图元参数等）：形状由使用者决定，这里只确认它是个对象
      if (v != null && typeof v !== 'object') errors.push(`${k} 应当是参数对象`);
      continue;
    }
    if (d.type === 'enum') {
      if (!d.options.includes(v)) errors.push(`${k} 不是合法取值: ${v}`);
      continue;
    }
    if (isCurve(v)) continue;      // 曲线参数透传
    const n = Number(v);
    if (!Number.isFinite(n)) { errors.push(`${k} 不是数值: ${v}`); continue; }
    if (d.min != null && n < d.min) errors.push(`${k} 小于下限 ${d.min}`);
    if (d.max != null && n > d.max) errors.push(`${k} 超过上限 ${d.max}`);
  }
  return errors;
}

// —— 行为节点：直接从 BEHAVIORS 表生成，避免两处各维护一份 ——
// 行为的实现在 emit-compile 里（它要产出脚本），但节点图的「有哪些行为」必须与它同源。
export function behaviorNodeId(type) { return 'bhv.' + type; }

export function registerBehaviorNodes() {
  for (const [type, def] of Object.entries(BEHAVIORS)) {
    registerGraphNode({
      id: behaviorNodeId(type),
      kind: 'behavior',
      label: def.label,
      inputs: { particles: { type: 'particles' } },
      output: 'particles',
      params: def.params,
      // 行为是「逐帧作用」，在编辑器侧由图求值器的行为阶段处理（见 graph-eval.js），
      // 这里只登记参数与端口，不做逐点计算。
      eval: (inputs) => inputs.particles,
      compile: null,
    });
  }
}
