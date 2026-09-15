// 图求值器（编辑器侧）：把节点图算成点云。设计依据 docs/editor-v18-design.md §5.3。
//
// 两个求值器分工：这里用 JS 直求，快，给视口与面板用；播放端不实现图，只跑生成程序。
// 两者的一致性靠契约测试，不靠「看起来一样」。
//
// 关键约定：
//   - **只求输出节点的上游**：图里允许留没接上的试验分支，它们不该拖慢预览。
//   - **成环在建立连线时就拒绝**，这里再查一次兜底（文件可能被手改）。
//   - **增量失效**：`invalidateGraphNode(id)` 只让该节点的下游重算（见 dirty 集合）。
//   - 节点 eval 必须是纯函数：不许就地改上游的输出（否则缓存会串味）。

import { getGraphNode, normalizeNodeParams, validateNodeParams, PORT_TYPES } from './graph-nodes.js';
import { registerBuiltinGraphNodes } from './graph-builtins.js';

// —— 缓存 ——
// key = 节点 id，value = { sig, value }。sig 是「这个节点的输入摘要」：
// 节点的类型+参数 + 各上游的 sig。上游一变，sig 就变，缓存自然作废——
// 比手工维护「谁依赖谁」可靠，也天然支持成链的深层失效。
const cache = new Map();
// 被显式标脏的节点：它和它的下游都要重算
const dirty = new Set();

let clock = 0;   // 每次求值递增；用于给同一帧内的重复求值去重（同一 sig 直接命中）

export function _clearGraphCache() { cache.clear(); dirty.clear(); }

/**
 * 让某个节点（及其下游）重算。参数改了、上游结构变了都走它。
 * @param {string[]|string} ids
 * @param {object} [graph] 给了图才能连带标脏下游
 */
export function invalidateGraphNode(ids, graph) {
  const list = Array.isArray(ids) ? ids : [ids];
  for (const id of list) dirty.add(id);
  if (!graph) return;
  const order = topoOrder(graph).order;
  const defs = new Map((graph.nodes || []).map(n => [n.id, n]));
  // 从被标脏的点开始，沿连线往下游扩散
  const downstream = new Map();
  for (const e of graph.edges || []) {
    if (!downstream.has(e.from)) downstream.set(e.from, []);
    downstream.get(e.from).push(e.to);
  }
  const stack = [...list];
  const seen = new Set(list);
  while (stack.length) {
    const cur = stack.pop();
    for (const nxt of downstream.get(cur) || []) {
      if (seen.has(nxt)) continue;
      seen.add(nxt);
      dirty.add(nxt);
      stack.push(nxt);
    }
  }
  void order; void defs;
}

// —— 结构检查 ——

/**
 * 拓扑排序 + 成环检测。
 * @returns {{order:string[], cycle:string[]|null, unknown:string[]}}
 */
export function topoOrder(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  const ids = new Set();
  const unknown = [];
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string') continue;
    if (!getGraphNode(n.type)) unknown.push(n.id);
    ids.add(n.id);
  }
  const indeg = new Map();
  const out = new Map();
  for (const id of ids) { indeg.set(id, 0); out.set(id, []); }
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    out.get(e.from).push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  }
  const queue = [...ids].filter(id => indeg.get(id) === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const nxt of out.get(id)) {
      indeg.set(nxt, indeg.get(nxt) - 1);
      if (indeg.get(nxt) === 0) queue.push(nxt);
    }
  }
  const cycle = order.length === ids.size ? null : [...ids].filter(id => !order.includes(id));
  return { order, cycle, unknown };
}

/**
 * 连线类型校验：源节点的输出类型必须和目标端口的声明类型一致。
 * @returns {string|null} 错误说明，合法时返回 null
 */
export function checkEdge(graph, edge) {
  // 自环先查：它和「端口存不存在」无关，先报「连到自己」更贴切
  if (edge.from === edge.to) return '节点不能连到自己';
  const fromNode = (graph.nodes || []).find(n => n.id === edge.from);
  const toNode = (graph.nodes || []).find(n => n.id === edge.to);
  if (!fromNode) return `连线起点不存在: ${edge.from}`;
  if (!toNode) return `连线终点不存在: ${edge.to}`;
  const fromDef = getGraphNode(fromNode.type);
  const toDef = getGraphNode(toNode.type);
  if (!fromDef) return `未注册的节点类型: ${fromNode.type}`;
  if (!toDef) return `未注册的节点类型: ${toNode.type}`;
  const port = (toDef.inputs || {})[edge.port];
  if (!port) return `${toDef.id} 没有输入端口 ${edge.port}`;
  if (!PORT_TYPES.includes(port.type)) return `端口类型非法: ${port.type}`;
  if (fromDef.output !== port.type) {
    return `类型不匹配：${fromDef.id} 输出 ${fromDef.output}，${toDef.id}.${edge.port} 需要 ${port.type}`;
  }
  return null;
}

/** 加上这条线会不会成环（建立连线前的检查） */
export function wouldCreateCycle(graph, edge) {
  const probe = {
    nodes: graph.nodes || [],
    edges: [...(graph.edges || []), edge],
  };
  return topoOrder(probe).cycle != null;
}

// —— 求值 ——

/**
 * 求值整张图。
 *
 * @param {object} graph { nodes:[{id,type,params}], edges:[{from,to,port}], output }
 * @param {object} [opts] { maxPoints } 点数上限（超出直接报错，别等视口卡死）
 * @returns {{ok:boolean, cloud?:object, errors:string[], nodes?:object, order?:string[]}}
 */
export function evalGraph(graph, opts = {}) {
  registerBuiltinGraphNodes();
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  const errors = [];

  if (!nodes.length) return { ok: true, cloud: emptyCloud(), errors, order: [] };

  const { order, cycle, unknown } = topoOrder(graph);
  if (cycle && cycle.length) {
    return { ok: false, cloud: null, errors: [`图里有环：${cycle.join(' → ')}`], order: [] };
  }
  for (const id of unknown) {
    const n = nodes.find(x => x.id === id);
    errors.push(`未注册的节点类型: ${n && n.type}`);
  }
  if (errors.length) return { ok: false, cloud: null, errors, order };

  // 每条边在做类型校验时都要过一遍；写错类型的连线不该悄悄生效
  for (const e of edges) {
    const bad = checkEdge(graph, e);
    if (bad) errors.push(bad);
  }
  if (errors.length) return { ok: false, cloud: null, errors, order };

  // 只求输出节点的上游
  const outId = graph.output || nodes[nodes.length - 1].id;
  const needed = collectUpstream(nodes, edges, outId);

  const byId = new Map(nodes.map(n => [n.id, n]));
  const inputsOf = new Map();   // 节点 id → { 端口: 上游节点 id }
  for (const e of edges) {
    if (!needed.has(e.to)) continue;
    if (!inputsOf.has(e.to)) inputsOf.set(e.to, {});
    inputsOf.get(e.to)[e.port] = e.from;
  }

  const results = {};
  // 每个节点的「输入摘要」：类型 + 参数 + 各上游的摘要。
  // 必须先算摘要再决定用不用缓存——上游参数一改，它自己的摘要变，下游的摘要跟着变，
  // 整条下游自动作废，不用手工维护失效传播。
  const sigs = new Map();
  for (const id of order) {
    if (!needed.has(id)) continue;
    const node = byId.get(id);
    const def = getGraphNode(node.type);
    if (!def) continue;

    const params = normalizeNodeParams(node.type, node.params);
    const paramErrors = validateNodeParams(node.type, params);
    if (paramErrors.length) {
      errors.push(`${id}(${node.type}): ${paramErrors.join('、')}`);
      continue;
    }

    // 输入：按端口取上游结果；缺上游时按「首个可用输入」的惯例补齐可选端口
    const wired = inputsOf.get(id) || {};
    const inputs = {};
    for (const [portName, portDef] of Object.entries(def.inputs || {})) {
      const srcId = wired[portName];
      if (srcId != null) { inputs[portName] = results[srcId]; continue; }
      if (portDef.optional) continue;
      // 未接线的必需端口：允许「类型相同的唯一输入」自动接上（面板里最省事的路径）
      const fallback = Object.entries(inputs).find(([, v]) => v && v.__portType === portDef.type);
      if (fallback) { inputs[portName] = fallback[1]; continue; }
      errors.push(`${id}(${node.type}) 的输入 ${portName} 没有接线`);
    }
    if (errors.length) return { ok: false, cloud: null, errors, order };

    const upstreamSigs = Object.entries(wired)
      .map(([port, srcId]) => `${port}:${sigs.get(srcId) || '?'}`)
      .sort()
      .join(',');
    const sig = `${node.type}|${JSON.stringify(params)}|${upstreamSigs}`;
    sigs.set(id, sig);

    const cached = cache.get(id);
    if (cached && cached.sig === sig && !dirty.has(id)) {
      results[id] = cached.value;
      continue;
    }

    let value;
    try {
      value = def.eval(inputs, params, { node, graph, opts });
    } catch (e) {
      errors.push(`${id}(${node.type}) 求值失败: ${e && e.message ? e.message : e}`);
      continue;
    }
    // 打上端口类型，供「自动接线」与后续校验使用
    if (value && typeof value === 'object' && !Array.isArray(value)) value.__portType = def.output;
    cache.set(id, { sig, value });
    dirty.delete(id);
    results[id] = value;

    const maxPoints = opts.maxPoints == null ? 200000 : opts.maxPoints;
    if (value && typeof value.count === 'number' && value.count > maxPoints) {
      errors.push(`${id}(${node.type}) 产出 ${value.count} 个点，超过上限 ${maxPoints}；请降低采样密度`);
      return { ok: false, cloud: null, errors, order };
    }
  }

  if (errors.length) return { ok: false, cloud: null, errors, order };
  const outNode = byId.get(outId);
  if (!outNode) return { ok: false, cloud: null, errors: [`输出节点不存在: ${outId}`], order };
  const cloud = results[outId] || emptyCloud();
  return { ok: true, cloud, errors: [], order, nodes: results };
}

function emptyCloud() { return { positions: new Float32Array(0), count: 0, attrs: {} }; }

/**
 * 输出节点的参数（缩放/寿命/自发光/光照）。
 * 它是「发射设置」，由图的使用方（导出、统计）应用，不是节点求值的一部分。
 * 图里没接输出节点时给空对象，调用方用自己的默认值。
 */
export function outputParams(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const id = graph && graph.output;
  const node = nodes.find(n => n.id === id) || (nodes.length ? nodes[nodes.length - 1] : null);
  if (!node) return { params: {}, found: false };
  if (node.type !== 'output.particles') return { params: {}, found: false };
  return { params: normalizeNodeParams(node.type, node.params), found: true };
}

/** 从输出节点沿反向边收集所有上游节点（含自己） */
function collectUpstream(nodes, edges, outId) {
  const incoming = new Map();
  for (const e of edges) {
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e.from);
  }
  const seen = new Set();
  const stack = [outId];
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const p of incoming.get(cur) || []) stack.push(p);
  }
  return seen;
}
