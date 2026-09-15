// 图 → 生成程序：让**图产出的物体也是参数化生成**，而不是把算好的坐标烘进文件。
// （设计依据 docs/editor-v18-design.md §19 与 §6.4。）
//
// 编译方式：按拓扑序走一遍图，边收集「常量声明」与「逐点语句」，最后拼成
// `const 表…` + `func setup() { while (i < n) { <逐点语句>; spawn; position } }`。
//
// ## 两个关键设计
//
// **1) 逐点语句只依赖一个「序号表达式」**（`state.idx`，默认 `'i'`）。
// 位置链上的每个节点都是在算 `f(idx)`：采样节点把 idx 映射成三角形与重心坐标，
// 修改器只是接着做坐标变换。会**改变点数**的节点（镜像复制）把 idx 换成
// `mod(i, n0)`——折回前半段——于是整条链自动跟着重算，不需要「两趟模型」。
//
// **2) 支持的边界显式列在 `UNSUPPORTED` 里，遇到就整图回退烘焙。**
// 判据只有一条：**程序算得出来的才编译**。播放端没有位运算符（§19.1），
// 算不出 mulberry32；也没有 Simplex 噪声的编辑器侧同构实现，所以 `modify.noise`
// 目前只能烘焙。
//
// 为什么**不混着来**（一半现算、一半烘）：混了以后「这个物体为什么这么大」
// 就没法解释了，而且某个节点从「支持」变「不支持」时体积会突然跳变。
// 回退原因通过返回值报告给调用方，面板据此提示用户。

import { getGraphNode } from './graph-nodes.js';
import { surfaceSampleTables, VERT_QUANT, SAMPLE_LANES } from './sample-program.js';
import { coerceParams, buildPrimitiveGeometry } from './geometry-primitives.js';
import { outputParams } from './graph-eval.js';
import { HASH_LANES } from './rand.js';

// 暂时没有程序化实现的节点：遇到就让整图回退烘焙。
// 写下原因，方便以后逐个补上时知道当初卡在哪。
export const UNSUPPORTED = {
  'modify.noise': '播放端是 Simplex 噪声，与编辑器侧的值噪声不同构；要程序化得先统一算法',
  'select.scalar': '按属性选择要逐点保留属性缓冲，当前编译模型只有位置链',
  'select.byPosition': '同上：选择集要作为逐点状态参与后续节点',
  'operate.mapRange': '同上：要把属性缓冲映射后再写回',
  'operate.ramp': '同上：属性依赖位置，需要「先算位置、再算属性」的两趟模型',
  'operate.colorGradient': '同上：逐点颜色目前只能在烘焙路径写数组',
  'operate.setAttr': '同上：逐点属性目前只能在烘焙路径写数组',
  'modify.array': '阵列会改变点数（源点数 × 副本数），当前编译模型是保点数的',
};

const SUPPORTED = new Set([
  'geometry.primitive',
  'sample.surface',
  'modify.expand',
  'modify.swirl',
  'modify.mirror',
  'modify.scatter',
  'output.particles',
]);

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(8)));
};

/**
 * 这张图能不能整体编译成程序？
 *
 * 当前编译模型是**保点数**的：一个序号 `i` 恰好映射成一个点（位置链 `f(i)`）。
 * 所以「会改变点数」的节点（镜像复制、阵列、选择集）都不在支持范围内——
 * 它们需要「第几个源点 → 第几个副本」的额外映射，属于分叉/合并那一轮的事。
 * 这类节点写进 UNSUPPORTED 并说明原因，遇到就整图回退烘焙。
 */
export function canCompileGraph(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const baked = [];
  for (const n of nodes) {
    const def = getGraphNode(n.type);
    if (!def) return { ok: false, reason: `未注册的节点类型: ${n.type}`, baked: [] };
    if (def.kind === 'behavior') continue;   // 行为不参与点云生成
    if (n.type === 'modify.mirror' && (n.params || {}).mode !== 'flip') {
      baked.push(`modify.mirror(${(n.params || {}).mode})`);
      continue;
    }
    if (!SUPPORTED.has(n.type)) baked.push(n.type);
  }
  if (baked.length) {
    const uniq = [...new Set(baked)];
    const reason = uniq.map(t => {
      if (t.startsWith('modify.mirror')) return `${t} 会改变点数，当前编译模型是保点数的`;
      return `${t}：${UNSUPPORTED[t] || '未实现程序化'}`;
    }).join('；');
    return { ok: false, baked: uniq, reason: `图里的 ${uniq.join('、')} 暂时只能烘焙：${reason}` };
  }
  return { ok: true, baked: [] };
}

function geometryOf(node) {
  const params = node.params || {};
  const prim = params.primitive;
  if (!prim) return null;
  try {
    return buildPrimitiveGeometry(prim, coerceParams(prim, params.args || {}));
  } catch {
    return null;
  }
}

/**
 * 编译整张图为程序化生成程序。
 *
 * @param {object} graph { nodes, edges, output }
 * @param {object} [opts] { seed, maxParticles }
 * @returns {{ok:boolean, source?:string, count?:number, reason?:string, stats?:object, baked?:string[]}}
 */
export function compileGraphToProgram(graph, opts = {}) {
  const gate = canCompileGraph(graph);
  if (!gate.ok) return { ok: false, reason: gate.reason, baked: gate.baked };

  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const outId = graph.output || (nodes.length ? nodes[nodes.length - 1].id : null);
  if (!outId || !byId.has(outId)) return { ok: false, reason: `输出节点不存在: ${outId}` };

  const inputsOf = new Map();
  for (const e of edges) {
    if (!inputsOf.has(e.to)) inputsOf.set(e.to, {});
    inputsOf.get(e.to)[e.port] = e.from;
  }

  // 只编译输出节点的上游
  const needed = new Set();
  {
    const stack = [outId];
    while (stack.length) {
      const cur = stack.pop();
      if (needed.has(cur)) continue;
      needed.add(cur);
      for (const src of Object.values(inputsOf.get(cur) || {})) stack.push(src);
    }
  }

  const consts = [];
  const body = [];
  const state = {
    idx: 'i',
    count: 0,
    seed: (opts.seed | 0) || 0,
    q: VERT_QUANT,
    geo: null,
    v: ['st_x', 'st_y', 'st_z'],
    varSeq: 0,
  };

  for (const id of topoFor(nodes, edges)) {
    if (!needed.has(id)) continue;
    const node = byId.get(id);
    const def = getGraphNode(node.type);
    if (!def || def.kind === 'behavior') continue;
    const r = compileNode(node, state, consts, body);
    if (!r.ok) return { ok: false, reason: r.reason };
  }

  const maxParticles = opts.maxParticles == null ? 50000 : opts.maxParticles;
  if (state.count === 0) return { ok: false, reason: '图没有产出任何点' };
  if (state.count > maxParticles) {
    return {
      ok: false,
      reason: `粒子数 ${state.count} 超过上限 ${maxParticles}；请降低采样密度`,
      stats: { particles: state.count },
    };
  }

  const outP = outputParams(graph).params;
  const scale = outP.scale == null ? 1 : outP.scale;
  const life = outP.life == null ? -1 : outP.life;
  const glow = !!outP.glow;
  const light = Math.max(0, Math.min(15, Math.round(outP.light || 0)));

  const lines = [];
  lines.push('// 由编辑器节点图编译生成：改图后请重新导出，不要手改');
  lines.push(`// 程序化生成｜${state.count} 点｜顶点量化 1/${state.q}｜表的大小只与几何有关`);
  for (const c of consts) lines.push(c);
  lines.push('');
  lines.push('func setup() {');
  lines.push('  let i = 0');
  lines.push(`  while (i < ${state.count}) {`);
  lines.push('    let p = this.spawn({');
  lines.push('      color: [1, 1, 1, 1],');
  lines.push(`      scale: ${F(scale)},`);
  lines.push(`      glow: ${glow ? 'true' : 'false'},`);
  lines.push(`      light: ${light},`);
  lines.push(`      life: ${Number.isFinite(Number(life)) ? Math.round(life) : -1}`);
  lines.push('    })');
  for (const b of body) lines.push('    ' + b);
  lines.push(`    p.position = [${state.v[0]}, ${state.v[1]}, ${state.v[2]}]`);
  lines.push('    i = i + 1');
  lines.push('  }');
  lines.push('}');

  const source = lines.join('\n');
  return {
    ok: true,
    source,
    count: state.count,
    stats: { particles: state.count, chars: source.length, procedural: true },
  };
}

// 拓扑序（只用于排编译顺序；成环已被 graph-eval 拒掉）
function topoFor(nodes, edges) {
  const ids = new Set(nodes.map(n => n.id));
  const indeg = new Map([...ids].map(i => [i, 0]));
  const out = new Map([...ids].map(i => [i, []]));
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    out.get(e.from).push(e.to);
    indeg.set(e.to, indeg.get(e.to) + 1);
  }
  const queue = [...ids].filter(i => indeg.get(i) === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const nxt of out.get(id)) {
      indeg.set(nxt, indeg.get(nxt) - 1);
      if (indeg.get(nxt) === 0) queue.push(nxt);
    }
  }
  return order;
}

/** 生成一个唯一的名字（多个同类节点叠在一起时不能撞名） */
function fresh(state, base) {
  state.varSeq += 1;
  return `${base}${state.varSeq}`;
}

/**
 * 采样节点的逐点语句：把序号表达式映射成「三角形 + 重心坐标 → 位置」。
 *
 * 与 `sample-program.js` 的 `sampleFromTables` 是同一套公式；
 * 差别只有入参：那里写死 `i`，这里用 `state.idx`（被镜像之类的节点折过）。
 */
function sampleBody(state, T, seed, jitter) {
  const q = state.q;
  const out = [];
  out.push(`let st_target = hash(${seed}, ${state.idx} * ${HASH_LANES} + ${SAMPLE_LANES.tri}) * ${F(T.total)}`);
  out.push('let st_t = 0');
  out.push(`while (st_t < ${Math.max(0, T.cum.length - 1)} && gp_cum[st_t] < st_target) { st_t = st_t + 1 }`);
  out.push(`let st_u = hash(${seed}, ${state.idx} * ${HASH_LANES} + ${SAMPLE_LANES.u})`);
  out.push(`let st_v = hash(${seed}, ${state.idx} * ${HASH_LANES} + ${SAMPLE_LANES.v})`);
  out.push('if (st_u + st_v > 1) { st_u = 1 - st_u; st_v = 1 - st_v }');
  out.push(`let st_cu = ${F((1 - jitter) / 3)} + st_u * ${F(jitter)}`);
  out.push(`let st_cv = ${F((1 - jitter) / 3)} + st_v * ${F(jitter)}`);
  out.push('let st_cw = 1 - st_cu - st_cv');
  out.push('let st_i0 = gp_tri[st_t * 3]');
  out.push('let st_i1 = gp_tri[st_t * 3 + 1]');
  out.push('let st_i2 = gp_tri[st_t * 3 + 2]');
  out.push(`let st_x = (gp_p[st_i0 * 3] * st_cw + gp_p[st_i1 * 3] * st_cu + gp_p[st_i2 * 3] * st_cv) / ${q}`);
  out.push(`let st_y = (gp_p[st_i0 * 3 + 1] * st_cw + gp_p[st_i1 * 3 + 1] * st_cu + gp_p[st_i2 * 3 + 1] * st_cv) / ${q}`);
  out.push(`let st_z = (gp_p[st_i0 * 3 + 2] * st_cw + gp_p[st_i1 * 3 + 2] * st_cu + gp_p[st_i2 * 3 + 2] * st_cv) / ${q}`);
  return out;
}

/** 单节点编译：写常量、追加逐点语句、更新 state */
function compileNode(node, state, consts, body) {
  const P = node.params || {};

  if (node.type === 'geometry.primitive') {
    const geo = geometryOf(node);
    if (!geo) return { ok: false, reason: `${node.id} 的图元参数构建不出几何（导入网格要等 Phase 3）` };
    state.geo = geo;
    consts.push(intArray('gp_p', Array.from(geo.positions, v => Math.round(v * state.q))));
    consts.push(intArray('gp_tri', Array.from(geo.indices)));
    return { ok: true };
  }

  if (node.type === 'sample.surface') {
    if (!state.geo) return { ok: false, reason: `${node.id} 的上游没有可用几何` };
    const density = Math.max(0.0001, Number(P.density) || 8);
    const jitter = Math.min(1, Math.max(0, P.jitter == null ? 0.5 : Number(P.jitter)));
    const seed = (P.seed | 0) || state.seed;
    const T = surfaceSampleTables(state.geo, density);
    if (!T.count) return { ok: false, reason: `${node.id} 采样结果为空` };
    consts.push(intArray('gp_cum', T.cum.map(v => Number(v.toPrecision(8)))));
    body.push(...sampleBody(state, T, seed, jitter));
    state.count = T.count;
    state.v = ['st_x', 'st_y', 'st_z'];
    return { ok: true };
  }

  if (node.type === 'output.particles') return { ok: true };

  if (node.type === 'modify.expand') {
    const a = F(Math.max(0, Number(P.amount) || 0));
    const [x, y, z] = next3(state);
    body.push(`let ${x} = ${state.v[0]} * ${a}`);
    body.push(`let ${y} = ${state.v[1]} * ${a}`);
    body.push(`let ${z} = ${state.v[2]} * ${a}`);
    state.v = [x, y, z];
    return { ok: true };
  }

  if (node.type === 'modify.swirl') {
    const s = F(Number(P.strength) || 0);
    const [x, y, z] = next3(state);
    const a = fresh(state, 'gp_a');
    const c = fresh(state, 'gp_c');
    const sn = fresh(state, 'gp_s');
    // 绕 Y 轴旋转，角度随高度线性变化（与 graph-builtins 的 JS 版同一公式）
    body.push(`let ${a} = ${s} * ${state.v[1]}`);
    body.push(`let ${c} = cos(${a})`);
    body.push(`let ${sn} = sin(${a})`);
    body.push(`let ${x} = ${state.v[0]} * ${c} - ${state.v[2]} * ${sn}`);
    body.push(`let ${z} = ${state.v[0]} * ${sn} + ${state.v[2]} * ${c}`);
    body.push(`let ${y} = ${state.v[1]}`);
    state.v = [x, y, z];
    return { ok: true };
  }

  if (node.type === 'modify.scatter') {
    const amt = F(Number(P.amount) || 0);
    const seed = (P.seed | 0) || state.seed;
    const [x, y, z] = next3(state);
    // lane 必须与 `graph-builtins.js` 的 `randAtS(p.seed, i, 1..3)` **逐个对上**：
    // 那边是 lane 1/2/3。早先这里写成 4/5/6，两端算出的抖动完全不同，
    // 预览与程序的位置差 0.34 格（`test/graph-compile.test.js` 的 scatter 用例抓到的）。
    const lanes = [1, 2, 3];
    const d = lanes.map((lane, k) => {
      const nm = fresh(state, `gp_d${'xyz'[k]}`);
      body.push(`let ${nm} = (hash(${seed}, ${state.idx} * ${HASH_LANES} + ${lane}) * 2 - 1) * ${amt}`);
      return nm;
    });
    body.push(`let ${x} = ${state.v[0]} + ${d[0]}`);
    body.push(`let ${y} = ${state.v[1]} + ${d[1]}`);
    body.push(`let ${z} = ${state.v[2]} + ${d[2]}`);
    state.v = [x, y, z];
    return { ok: true };
  }

  if (node.type === 'modify.mirror') {
    const axis = P.axis === 'x' ? 0 : (P.axis === 'y' ? 1 : 2);
    if (P.mode !== 'flip') {
      // duplicate 会让点数翻倍。禁止的理由见 canCompileGraph：程序导出走的是
      // 「序号 i → 恰好一个点」的映射，复制类节点需要把「第几个源点」也算进序号里，
      // 那是另一套模型，留给支持分叉/合并的那一轮。
      return { ok: false, reason: `${node.id} 的 duplicate 会改变点数，当前编译模型不支持` };
    }
    const vx = fresh(state, 'gp_x'), vy = fresh(state, 'gp_y'), vz = fresh(state, 'gp_z');
    const src = [...state.v];
    const out = [src[0], src[1], src[2]];
    out[axis] = `(-${src[axis]})`;
    body.push(`let ${vx} = ${out[0]}`);
    body.push(`let ${vy} = ${out[1]}`);
    body.push(`let ${vz} = ${out[2]}`);
    state.v = [vx, vy, vz];
    return { ok: true };
  }

  return { ok: false, reason: `${node.type} 没有程序化实现` };
}

/** 取三个新名字给「下一份坐标」用（避免与前一层撞名） */
function next3(state) {
  return [fresh(state, 'gp_x'), fresh(state, 'gp_y'), fresh(state, 'gp_z')];
}

function intArray(name, values, perLine = 24) {
  const parts = [];
  for (let i = 0; i < values.length; i += perLine) {
    parts.push('  ' + Array.prototype.slice.call(values, i, i + perLine).join(','));
  }
  return `const ${name} = [\n${parts.join(',\n')}\n]`;
}
