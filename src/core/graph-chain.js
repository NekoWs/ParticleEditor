// 修改器栈视图 ↔ 单链图：设计文档 §5.1 定的形态是「图是核心数据结构，
// **线性修改器栈只是 UI 视图**：面板里显示为一列可拖拽排序的修改器，底层是单链图」。
//
// 这个模块就是那层视图转换 + 图上的编辑原语。为什么单独立一个：
//   - 面板要的是「一列有序的修改器」，图要的是「节点 + 连线」；
//     两边来回转的逻辑（以及转不动的情况）必须集中在一处，不然面板里会散落一堆
//     关于节点 id、端口名的假设。
//   - 图编辑（加/删/重排/连线）**必须校验**：端口类型对不对、会不会成环。
//     校验逻辑在 graph-eval.js 里已有（`checkEdge`/`wouldCreateCycle`），这里复用它。
//
// 边界（要老实说）：这个视图只支持**单链**——一个源、一串逐个相接的修改器、一个输出。
// 图本身允许分叉/合并（以后开放），那时面板改用别的呈现；本模块的转换遇到
// 分叉图会明确返回「不是单链」，而不是猜一个顺序出来。

import { getGraphNode, defaultNodeParams, normalizeNodeParams } from './graph-nodes.js';
import { checkEdge, wouldCreateCycle, topoOrder } from './graph-eval.js';

// 单链的固定端点 id：用稳定名字，方便面板与测试都拿得到
export const CHAIN_SOURCE_ID = 'src';
export const CHAIN_SAMPLE_ID = 'smp';
export const CHAIN_OUTPUT_ID = 'out';

/**
 * 把单链图拆成「源 / 采样 / 修改器序列 / 输出」四段。
 *
 * 修改器链按连线顺序排：从采样节点出发，顺着 `points` 端口一路走到底。
 * 遇到分叉（一个节点有多个下游）或断链就停下，并把 rest 报回去让调用方处理。
 *
 * @returns {{source:object|null, sample:object|null, modifiers:object[],
 *            output:object|null, chainOk:boolean, reason?:string}}
 */
export function readChain(graph) {
  const nodes = (graph && graph.nodes) || [];
  const edges = (graph && graph.edges) || [];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const outEdges = new Map();
  for (const e of edges) {
    if (!outEdges.has(e.from)) outEdges.set(e.from, []);
    outEdges.get(e.from).push(e);
  }

  const source = nodes.find(n => n.type === 'geometry.primitive') || null;
  const sample = nodes.find(n => n.type === 'sample.surface') || null;
  const output = nodes.find(n => n.type === 'output.particles') || null;

  if (!source || !sample || !output) {
    return { source, sample, modifiers: [], output, chainOk: false, reason: '图里缺少源/采样/输出三件套之一' };
  }

  // 从采样节点顺着 points 端口往下走
  const modifiers = [];
  const seen = new Set([sample.id]);
  let cur = sample;
  while (true) {
    const outs = (outEdges.get(cur.id) || []).filter(e => e.port === 'points' || e.port === undefined);
    // 只走「下游是修改器」的那条；下游是输出则到站
    const toMod = outs.filter(e => {
      const n = byId.get(e.to);
      return n && n.type !== 'output.particles';
    });
    if (toMod.length === 0) break;
    if (toMod.length > 1) {
      return { source, sample, modifiers, output, chainOk: false, reason: '图在这里分叉了（一个节点接了两个下游），不是单链' };
    }
    const next = byId.get(toMod[0].to);
    if (!next) break;
    if (seen.has(next.id)) {
      return { source, sample, modifiers, output, chainOk: false, reason: '链上出现环' };
    }
    seen.add(next.id);
    modifiers.push(next);
    cur = next;
  }

  // 链尾必须接输出，且输出只接这一个上游（单链的定义）
  const tail = modifiers.length ? modifiers[modifiers.length - 1] : sample;
  const toOut = (outEdges.get(tail.id) || []).filter(e => e.to === output.id);
  if (toOut.length !== 1) {
    return { source, sample, modifiers, output, chainOk: false, reason: '链尾没有接到输出节点' };
  }
  // 输出节点只能有一个上游
  const intoOut = edges.filter(e => e.to === output.id);
  if (intoOut.length !== 1) {
    return { source, sample, modifiers, output, chainOk: false, reason: '输出节点接了多个上游，不是单链' };
  }
  // 链上不应有游离的修改器
  const onChain = new Set([sample.id, ...modifiers.map(m => m.id)]);
  const loose = nodes.filter(n => getGraphNode(n.type) && getGraphNode(n.type).kind === 'modify' && !onChain.has(n.id));
  if (loose.length) {
    return { source, sample, modifiers, output, chainOk: false, reason: `有 ${loose.length} 个修改器没接进链里` };
  }

  return { source, sample, modifiers, output, chainOk: true };
}

/**
 * 用「源 / 采样 / 修改器序列 / 输出」四段拼回图。
 * 节点 id 保持原样（已有的沿用），新加的用调用方给的前缀生成。
 */
export function writeChain({ source, sample, modifiers = [], output }) {
  const nodes = [source, sample, ...modifiers, output];
  const edges = [];
  // 源 → 采样
  edges.push({ from: source.id, to: sample.id, port: 'geometry' });
  // 采样 → 修改器… → 输出
  let prev = sample;
  for (const m of modifiers) {
    edges.push({ from: prev.id, to: m.id, port: 'points' });
    prev = m;
  }
  edges.push({ from: prev.id, to: output.id, port: 'points' });
  return { nodes, edges, output: output.id };
}

/** 造一个修改器节点（带默认参数），id 由调用方保证唯一 */
export function makeModifier(typeId, id) {
  const def = getGraphNode(typeId);
  if (!def) return null;
  if (def.kind !== 'modify') return null;
  return { id, type: typeId, params: defaultNodeParams(typeId) };
}

/**
 * 在修改器序列的指定位置插入一个节点。
 *
 * 为什么「插入」要单独做而不是让面板自己 splice：插入之后**连线要重接**，
 * 而重接必须过类型校验（免得把 geometry 端口接到 points 上）。
 * @returns {{ok:boolean, chain?:object, reason?:string}}
 */
export function insertModifier(chain, typeId, id, index) {
  const mod = makeModifier(typeId, id);
  if (!mod) return { ok: false, reason: `不是一个可用的修改器类型: ${typeId}` };
  const mods = [...chain.modifiers];
  const at = Math.max(0, Math.min(mods.length, index == null ? mods.length : index));
  mods.splice(at, 0, mod);
  const next = writeChain({ ...chain, modifiers: mods });
  const bad = validateChain(next);
  if (bad) return { ok: false, reason: bad };
  return { ok: true, chain: { ...chain, modifiers: mods }, graph: next };
}

/** 从链上移除某个修改器（连带把它两侧接起来） */
export function removeModifier(chain, id) {
  const mods = chain.modifiers.filter(m => m.id !== id);
  if (mods.length === chain.modifiers.length) return { ok: false, reason: `链上没有这个修改器: ${id}` };
  const next = writeChain({ ...chain, modifiers: mods });
  const bad = validateChain(next);
  if (bad) return { ok: false, reason: bad };
  return { ok: true, chain: { ...chain, modifiers: mods }, graph: next };
}

/** 上移 / 下移（面板里的排序按钮） */
export function moveModifier(chain, id, delta) {
  const mods = [...chain.modifiers];
  const i = mods.findIndex(m => m.id === id);
  if (i < 0) return { ok: false, reason: `链上没有这个修改器: ${id}` };
  const j = i + delta;
  if (j < 0 || j >= mods.length) return { ok: false, reason: '已经到头了' };
  const [m] = mods.splice(i, 1);
  mods.splice(j, 0, m);
  const next = writeChain({ ...chain, modifiers: mods });
  const bad = validateChain(next);
  if (bad) return { ok: false, reason: bad };
  return { ok: true, chain: { ...chain, modifiers: mods }, graph: next };
}

/**
 * 校验整条链：成环 + 每条连线的端口类型。
 * 拼图之后**必须**过这一遍——面板是可以把节点顺序改乱的。
 * @returns {string|null} 错误说明，合法时 null
 */
export function validateChain(graph) {
  if (topoOrder(graph).cycle) return '链上出现环';
  for (const e of graph.edges || []) {
    const bad = checkEdge(graph, e);
    if (bad) return bad;
  }
  return null;
}

/**
 * 空图（新物体还没建图时用）：源 → 采样 → 输出。
 *
 * `seed` 用来把**物体当前的样子**带进图里：不传就会建成默认的 `primitive(box)`，
 * 于是一个球体在「第一次打开修改器面板」之后变成了盒子——静默改掉几何是这里最糟的失败方式
 * （用户报的「改半径没反应」就是它：图一建起来，几何就由图决定，物体参数再也不参与求值）。
 *
 * @param {{source?:string, sample?:string, output?:string}} ids
 * @param {{primitive?:string, args?:object, sampling?:object}} [seed]
 */
export function emptyChain(ids = {}, seed = {}) {
  const srcParams = defaultNodeParams('geometry.primitive');
  if (seed.primitive) srcParams.primitive = seed.primitive;
  if (seed.args) srcParams.args = { ...seed.args };
  const smpParams = defaultNodeParams('sample.surface');
  const s = seed.sampling || {};
  for (const k of ['method', 'density', 'jitter', 'seed']) {
    if (s[k] != null) smpParams[k] = s[k];
  }
  const src = { id: ids.source || CHAIN_SOURCE_ID, type: 'geometry.primitive', params: srcParams };
  const smp = { id: ids.sample || CHAIN_SAMPLE_ID, type: 'sample.surface', params: smpParams };
  const out = { id: ids.output || CHAIN_OUTPUT_ID, type: 'output.particles', params: defaultNodeParams('output.particles') };
  return { source: src, sample: smp, modifiers: [], output: out, chainOk: true, graph: writeChain({ source: src, sample: smp, modifiers: [], output: out }) };
}

/**
 * 面板要显示的那条链。
 *
 * **有图用图；没图就按物体自己的参数造一条「虚拟链」**（`virtual: true`，不写进物体）。
 * 这样「看一眼修改器分区」不会改动物体的数据——早先这里是「没图就先造一张写进去」，
 * 于是打开面板这个只读动作把几何来源从「物体参数」换成了「图里的 box」
 * （用户报的「改半径/边长不生效」根因）。
 */
export function chainForObject(obj) {
  if (obj && obj.graph && Array.isArray(obj.graph.nodes) && obj.graph.nodes.length) {
    return readChain(obj.graph);
  }
  const prim = (obj && obj.params && obj.params.primitive) || 'box';
  const args = {};
  for (const [k, v] of Object.entries((obj && obj.params) || {})) {
    if (k === 'primitive' || k === 'ids') continue;
    args[k] = v;
  }
  const sampling = (obj && obj.sampling) || {};
  const c = emptyChain({}, {
    primitive: prim,
    args,
    sampling: { method: sampling.method || 'surface', density: sampling.density, jitter: sampling.jitter, seed: sampling.seed },
  });
  c.virtual = true;
  return c;
}

/** 给新修改器生成一个不撞的 id */
export function nextModifierId(graph, typeId) {
  const used = new Set(((graph && graph.nodes) || []).map(n => n.id));
  const base = 'm_' + String(typeId).replace(/^modify\./, '');
  let i = 1;
  while (used.has(base + i)) i++;
  return base + i;
}

/** 一条链的一行文字摘要（面板标题与测试都用它，保证口径一致） */
export function chainSummary(chain) {
  const parts = [];
  if (chain.source) parts.push(nodeLabel(chain.source));
  if (chain.sample) parts.push(nodeLabel(chain.sample));
  for (const m of chain.modifiers) parts.push(nodeLabel(m));
  if (chain.output) parts.push(nodeLabel(chain.output));
  return parts.join(' → ');
}

function nodeLabel(node) {
  const def = getGraphNode(node.type);
  const key = (def && def.label) || node.type;
  const label = key.startsWith('node.') ? key.slice(5) : key;
  const summary = def && typeof def.summary === 'function' ? def.summary(normalizeNodeParams(node.type, node.params)) : '';
  return summary ? `${label}(${summary})` : label;
}
