// 物体 → 生成程序：导出时的物化层（设计依据 docs/editor-v18-design.md §6.3）。
//
// 编辑器里物体是源数据，游戏里要看到的是粒子，所以导出时把每个物体编译成一段
// pdraw 脚本，作为函数对象写进 .pdrawc 现有的 `functions` section ——
// 播放端因此**一行 Kotlin 都不用改**。
//
// 本模块同时承担预算闸门（§17.3）：静态估算粒子数与指令数，超限就在导出前报错，
// 而不是等到游戏里掉帧。

import { listObjects, resolveInstance } from './objects.js';
import { getObjectType } from './object-registry.js';
import { evalObject, hasGraph } from './object-eval.js';
import { applyObjectTransform } from './geometry-primitives.js';
import { outputParams } from './graph-eval.js';
import { compileMeshObject, compileProceduralSample, MAX_PARTICLES, MAX_INSTRUCTIONS } from './compile.js';
import { compileGraphToProgram } from './graph-compile.js';
import { compileEmitter } from './emit-compile.js';
import { coerceEmitter, emitterCount } from './emitters.js';

// 预算阈值集中在这里；面板与导出共用同一个判定，避免「面板说能导、导出却报错」。
export const BUDGET = {
  maxParticles: MAX_PARTICLES,
  maxInstructions: MAX_INSTRUCTIONS,
};

/**
 * 物体是否由「发射器 + 行为」驱动（而不是几何采样）。
 * 有 sampling 的几何物体走 compile.js；有 emitter 的走 emit-compile.js。
 */
export function hasEmitter(obj) {
  return !!(obj && obj.emitter && obj.emitter.enabled !== false);
}

/**
 * 估算一个物体的生成程序代价。
 * @returns {{ok:boolean, reason?:string, particles:number, instructions:number, chars:number}}
 */
export function estimateObject(obj, opts = {}) {
  // 实例先解析成「定义 + 覆盖」的合并视图（§4.3）：导出与预览必须看到同一份参数，
  // 否则实例在游戏里会以空参数被编译（出个盒子），而编辑器里显示的是定义的样子。
  obj = resolveInstance(obj);
  const desc = getObjectType(obj.type);
  if (!desc) return { ok: false, reason: `未注册的类型 ${obj.type}`, particles: 0, instructions: 0, chars: 0 };

  // 发射器驱动的物体：粒子数由排布决定，程序由 emit-compile 生成
  if (hasEmitter(obj)) {
    const em = coerceEmitter(obj.emitter);
    const n = emitterCount(em);
    const maxP = opts.maxParticles == null ? BUDGET.maxParticles : opts.maxParticles;
    if (n > maxP) {
      return {
        ok: false, particles: n, instructions: 0, chars: 0,
        reason: `粒子数 ${n} 超过上限 ${maxP}；请降低排布密度（网格调小行列，其余调小 count）`,
      };
    }
    const r = compileEmitter(em, obj.behaviors || []);
    if (!r.ok) return { ok: false, reason: r.reason, particles: n, instructions: 0, chars: 0 };
    // 行为在 process 里逐粒子跑，指令数按「粒子 × 行为数 × 常数」粗估
    const instructions = n * (10 + 12 * (obj.behaviors || []).length);
    if (instructions > BUDGET.maxInstructions) {
      return {
        ok: false, particles: n, instructions, chars: r.source.length,
        reason: `估算指令数 ${Math.round(instructions)} 超过上限 ${BUDGET.maxInstructions}；请减少粒子数或行为`,
      };
    }
    return { ok: true, particles: n, instructions, chars: r.source.length, source: r.source };
  }

  if (desc.outputs !== 'geometry') {
    // 非几何物体（脚本/文字/音频句柄）不产生生成程序
    return { ok: true, particles: 0, instructions: 0, chars: 0, skipped: true };
  }
  // —— 有图：先试**程序化**编译（§19）；图里有暂时只能烘焙的节点时才退回烘焙 ——
  //
  // 为什么先试程序化：图的形状链（图元 → 采样 → 位移类修改器）完全算得出来，
  // 程序体积与点数无关。烘焙是「程序表达不了」时的退路，不是默认路径。
  // 判据与原因由 canCompileGraph 给出（见 graph-compile.js 的 UNSUPPORTED）。
  if (hasGraph(obj)) {
    const gp = compileGraphToProgram(obj.graph, {
      maxParticles: opts.maxParticles == null ? BUDGET.maxParticles : opts.maxParticles,
      seed: obj.sampling && obj.sampling.seed,
    });
    if (gp.ok) {
      return {
        ok: true,
        particles: gp.count,
        instructions: gp.count * 45,
        chars: gp.stats.chars,
        quantError: 0.5 / 64,
        procedural: true,
        fromGraph: true,
        source: gp.source,
      };
    }
    // 程序化不成：只有当原因是「图里有不支持的节点」时才退回烘焙。
    // 其它原因（超上限、采样为空）必须直接报错——悄悄换一种产物最难查。
    const graphBakeable = Array.isArray(gp.baked) && gp.baked.length > 0;
    if (!graphBakeable) {
      return { ok: false, reason: gp.reason, particles: 0, instructions: 0, chars: 0 };
    }
    // 记下退而求其次的原因，供面板提示
    opts = { ...opts, _graphBakeReason: gp.reason };
  }

  const ev = evalObject(obj, opts);
  if (!ev) return { ok: false, reason: '没有几何', particles: 0, instructions: 0, chars: 0 };
  if (ev.meshError) return { ok: false, reason: ev.meshError, particles: 0, instructions: 0, chars: 0 };
  if (!ev.sample || ev.sample.count === 0) {
    return { ok: false, reason: '采样结果为空', particles: 0, instructions: 0, chars: 0 };
  }
  // 物体的**旋转与缩放**在求值结果里是局部量，而导出只把 `transform.pos` 写成 `center`。
  // 不烘进顶点表的话，「转过 90° 的物体」在编辑器里躺着、在游戏里立着——预览与游戏内分岔。
  // 平移不在这里做：它由 `center` 承担。
  const geo = applyObjectTransform(ev.geometry, obj.transform);
  // 烘焙那条路读的是 `ev.sample.positions`（局部坐标），所以采样点也要套同一个变换——
  // 只变换几何不动采样，就会出现「程序里的表转了、坐标没转」这种更难查的分岔。
  const baked = applyObjectTransform(
    {
      positions: ev.sample.positions,
      // 图物体可能只有点、没有网格几何（`ev.geometry` 为 null），索引表给空的即可
      indices: ev.geometry ? ev.geometry.indices : new Uint32Array(0),
      vertexCount: ev.sample.count,
      triangleCount: 0,
    },
    obj.transform,
  );
  const sample = { ...ev.sample, positions: baked.positions };
  // 图的输出节点上挂着「发射设置」（缩放/寿命/自发光/光照）：它们不是节点求值的一部分，
  // 要在这里交给编译器当默认值，否则用户在输出节点上调的寿命在游戏内等于没设。
  const outP = hasGraph(obj) ? outputParams(obj.graph) : { params: {}, found: false };
  // 物体级外观（`obj.look`）是**默认值**：图存在时输出节点上的同名参数覆盖它。
  // 不给默认值的话，「导入模型铺成青色棱线」这种诉求只能靠建图才能表达。
  const look = obj.look || {};
  const emitOpts = {
    maxParticles: opts.maxParticles == null ? BUDGET.maxParticles : opts.maxParticles,
    // 多摆放合并（§4.3）：调用方给出这一组物体的中心，程序只生成一份
    ...(Array.isArray(opts.placements) && opts.placements.length > 1 ? { placements: opts.placements } : {}),
    ...(Array.isArray(look.color) ? { color: look.color } : {}),
    ...(look.scale != null ? { scale: look.scale } : {}),
    ...(look.glow != null ? { glow: look.glow } : {}),
    ...(look.light != null ? { light: look.light } : {}),
    ...(look.life != null ? { life: look.life } : {}),
    ...(outP.found ? {
      scale: outP.params.scale,
      life: outP.params.life,
      glow: outP.params.glow,
      light: outP.params.light,
    } : {}),
  };

  // —— 没有图、几何是内置图元或导入的网格、且是表面/棱/顶点/体素采样：走**程序化**编译 ——
  // 只把顶点/三角形/面积（或棱表/长度、格点参数）表写进程序，点在游戏内现算。
  // 这是 §19 的兑现点：程序体积与点数无关（5 万点与 96 点一样大），而不是把坐标烘成数组。
  // 体素另外要求图元有**闭式内外判定**（网格/曲线没有，会由编译器报明确原因）。
  const s = obj.sampling || {};
  const PROCEDURAL_METHODS = new Set(['surface', 'edge', 'vertex', 'voxel']);
  const canProcedural = !hasGraph(obj)
    && obj.type === 'mesh'
    && typeof desc.buildMesh !== 'function'
    && (s.method == null || s.method === '' || PROCEDURAL_METHODS.has(s.method))
    // 体素要闭式内外判定，而判定只对**内置图元**成立：挂了网格资产时物体体积不是
    // `params.primitive` 那个图元的体积（拿盒子的判定去填一个模型是错的）→ 退回烘焙。
    && !(s.method === 'voxel' && obj.meshAsset)
    && geo;
  if (canProcedural) {
    const pr = compileProceduralSample(obj, geo, {
      density: s.density, seed: s.seed, jitter: s.jitter, ...emitOpts,
    });
    if (pr.ok) {
      return {
        ok: true,
        particles: pr.stats.particles,
        instructions: pr.stats.instructions,
        chars: pr.stats.chars,
        quantError: pr.stats.quantError,
        procedural: true,
        source: pr.source,
      };
    }
    // 程序化这条路走不通（例如超上限）时**不要**悄悄退回烘焙：
    // 那会让「面板说能导、导出却变成另一种东西」。直接把原因报上去。
    return { ok: false, reason: pr.reason, particles: pr.stats ? pr.stats.particles : 0, instructions: 0, chars: 0 };
  }

  const r = compileMeshObject(obj, geo, sample, emitOpts);
  if (!r.ok) return { ok: false, reason: r.reason, particles: ev.sample.count, instructions: 0, chars: 0 };
  return {
    ok: true,
    particles: r.stats.particles,
    instructions: r.stats.instructions,
    chars: r.stats.chars,
    quantError: r.stats.quantError,
    source: r.source,
  };
}

/**
 * 把工程里的物体编译成函数对象（导出用）。
 * @returns {{functions:object[], totalParticles:number, errors:string[]}}
 */
export function buildObjectFunctions(opts = {}) {
  const functions = [];
  const errors = [];
  let totalParticles = 0;

  const allObjs = listObjects();
  for (let i = 0; i < allObjs.length; ) {
    const obj = allObjs[i];
    // 连续的同形物体（程序正文逐字节相同，只有中心不同）合成一份程序 + 多个摆放。
    // 判据用「去掉前两行注释后的正文」：那两行带物体名/点数，是唯一允许的差异。
    // 只对**程序化**物体做：烘焙路径的表里带绝对坐标，合并没有意义也不安全。
    const norm = (src) => String(src).split('\n').filter(l => !l.startsWith('//')).join('\n');
    let est = estimateObject(obj, opts);
    let groupEnd = i + 1;
    if (!est.skipped && est.ok) {
      const body = norm(est.source);
      while (groupEnd < allObjs.length) {
        const nxt = allObjs[groupEnd];
        const nEst = estimateObject(nxt, opts);
        if (!nEst.ok || nEst.skipped || !nEst.procedural || !est.procedural) break;
        if (norm(nEst.source) !== body) break;
        groupEnd++;
      }
      if (groupEnd - i > 1) {
        const centers = [];
        for (let g = i; g < groupEnd; g++) {
          const tr = allObjs[g].transform;
          centers.push(tr ? tr.pos.slice(0, 3) : [0, 0, 0]);
        }
        const merged = estimateObject(obj, { ...opts, placements: centers });
        if (merged.ok) est = merged;
        else groupEnd = i + 1;   // 合并失败就退回逐个（不留半接入）
      }
    }
    if (!est.ok) {
      errors.push(`${obj.id} ${obj.name || ''}: ${est.reason}`);
      i = groupEnd;
      continue;
    }
    if (est.skipped) { i = groupEnd; continue; }
    totalParticles += est.particles;
    if (totalParticles > (opts.maxParticles == null ? BUDGET.maxParticles : opts.maxParticles)) {
      errors.push(`粒子总数 ${totalParticles} 超过上限 ${BUDGET.maxParticles}；请降低采样密度或减少物体`);
      break;
    }
    functions.push({
      id: obj.id + 'fx',
      name: obj.name || obj.id,
      center: obj.transform ? obj.transform.pos.slice() : [0, 0, 0],
      source: est.source,
      seed: obj.sampling ? (obj.sampling.seed | 0) : 0,
      vars: {},
      duration: 0,
      fastMath: false,
      frameSync: false,
      spinSpace: obj.transform ? (obj.transform.spinSpace || 'local') : 'local',
      rotSpace: obj.transform ? (obj.transform.rotSpace || 'local') : 'local',
      st: 0,
      // 由物体编译出来的函数对象：编辑器打开时不重建（粒子由脚本自己 spawn），
      // 只是导出通道；标一下来源便于以后做「编译产物」提示。
      _fromObject: obj.id,
    });
    i = groupEnd;
  }
  return { functions, totalParticles, errors };
}

/**
 * 导出前的闸门：有错误就抛，把「哪个物体、哪一项超了」说清楚。
 * 返回编译产物供调用方写进 functions section。
 */
export function compileObjectsForExport(opts = {}) {
  const { functions, totalParticles, errors } = buildObjectFunctions(opts);
  if (errors.length) {
    const err = new Error('物体导出失败：' + errors.join('；'));
    err.objectErrors = errors;
    throw err;
  }
  return { functions, totalParticles };
}
