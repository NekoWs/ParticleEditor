// 物体求值管线：物体 → 几何 → 采样 → 缓存。
//
// 属性面板要显示「会有多少粒子」，视口要画预览点云，导出要拿同一份点集——
// 三处必须同源，否则会出现「面板说 5000、视口画的是旧的、导出又是另一份」。
// 这里把这条链收在一处并加缓存，键是「物体 id + 参数指纹」。
//
// 不含渲染、不含 DOM：可以在 Node 下裸测。

import { getObjectType } from './object-registry.js';
import { resolveInstance } from './objects.js';
import { buildPrimitiveGeometry } from './geom/geometry-primitives.js';
import { sampleGeometry, insideTestFor, MAX_SAMPLE_POINTS } from './geom/sampling.js';
import { getParticle } from './constants.js';
import { evalGraph, _clearGraphCache } from './graph-eval.js';
import { coercePins, hasPins, applyPinsToPositions } from './point-pins.js';
import { evalEmitterPreview, quantizePreviewTime } from './script/emitter-preview.js';
import { findMeshAsset } from './mesh-registry.js';
import { assetGeometry } from './mesh-assets.js';
import { editableGeometryOf, meshRevision } from './mesh.js';

// 每个物体的求值结果：{ geometry, sample, meshError, truncated }
const cache = new Map();

/**
 * 参数指纹：参数一变就重算。
 *
 * 图、钉子表、发射器与行为都要进指纹——它们都是求值的一部分，漏一个就会出现
 * 「改了但预览没动」这类最难查的错。
 * 发射器预览还带一个**量化过的预览时刻**：预览跟着播放头走（§19.2），
 * 但按 50ms 量化，否则每帧都是新键，缓存等于没有（每次都重跑 VM）。
 */
export function paramFingerprint(obj, opts = {}) {
  const s = obj.sampling || {};
  const pins = coercePins(obj.pins);
  // 缩放也要进指纹：采样密度按缩放折算（见下方 densityScale），改了缩放点数就变——
  // 不进指纹的话缓存会一直返回旧采样（「缩放了但点数没变」）。
  const scl = obj.transform && Array.isArray(obj.transform.scl) ? obj.transform.scl : null;
  // 可编辑网格也要进指纹，否则「在编辑模式里挪了顶点，视口与面板都不动」。
  // 不拼整份顶点表（那会让键变成几百 KB）：用网格数据的修订号 + 规模。
  const em = obj.editMesh;
  return JSON.stringify([
    obj.type, obj.params, s.method, s.density, s.seed, s.jitter, s.shellOnly === true,
    scl,
    obj.graph && obj.graph.nodes && obj.graph.nodes.length ? obj.graph : null,
    pins.idx.length ? pins : null,
    em ? ['em', meshRevision(em), em.n, em.f ? em.f.length : 0] : null,
    obj.emitter || null,
    obj.emitter ? (obj.behaviors || []) : null,
    obj.emitter && opts.timeMs != null ? quantizePreviewTime(opts.timeMs) : null,
  ]);
}
export function invalidateObject(id) {
  if (id == null) { cache.clear(); _clearGraphCache(); }
  else cache.delete(id);
}

/** 物体是否由节点图产出点云（阶段 2 起优先于「图元 + 采样」那条老路） */
export function hasGraph(obj) {
  return !!(obj && obj.graph && Array.isArray(obj.graph.nodes) && obj.graph.nodes.length > 0);
}

/**
 * 求值一个物体。
 * @returns {null | {geometry, sample, meshError, truncated, exact}}
 *   null 表示这个类型没有几何产物（如 script / camera）。
 */
export function evalObject(obj, opts = {}) {
  if (!obj) return null;
  // 实例先解析成「定义 + 覆盖」的合并视图（§4.3）：不解析的话实例会以空参数被求值
  // （面板显示默认值、导出出一个盒子），而用户在定义上看到的是另一套。
  obj = resolveInstance(obj);
  const desc = getObjectType(obj.type);
  if (!desc) return null;

  // 点云物体：它自己带着点（params.ids 指向的粒子），不需要几何与采样。
  // 迁移期的过渡形态，见 object-types.js 的 points 类型注释。
  if (obj.type === 'points') {
    const key = obj.id + '@' + paramFingerprint(obj, opts);
    const hitP = cache.get(obj.id);
    if (hitP && hitP.key === key) return hitP.value;
    const ids = Array.isArray(obj.params.ids) ? obj.params.ids : [];
    const pts = [];
    for (const id of ids) {
      const p = getParticle(id);
      if (p) pts.push(p.pos[0], p.pos[1], p.pos[2]);
    }
    const value = {
      geometry: null,
      sample: { positions: Float32Array.from(pts), count: pts.length / 3, method: 'points', exact: true, truncated: false },
      meshError: null, truncated: false, exact: true,
    };
    cache.set(obj.id, { key, value });
    return value;
  }

  if (desc.outputs !== 'geometry') return null;

  const key = obj.id + '@' + paramFingerprint(obj, opts);
  const hit = cache.get(obj.id);
  if (hit && hit.key === key) return hit.value;

  // —— 发射器优先：物体配了发射器就是「游戏里会铺出来的那一堆点」，预览必须跟着它 ——
  // （§19.2：跑导出的同一段程序拿产物当预览，不在 JS 里再实现一遍排布与行为）
  if (obj.emitter) {
    const em = evalEmitterPreview(obj, { timeMs: opts.timeMs, maxParticles: opts.limit });
    if (em && !em.error && em.count > 0) {
      const value = {
        geometry: null,
        sample: {
          positions: hasPins(obj.pins) ? applyPinsToPositions(em.positions, obj.pins) : em.positions,
          count: em.count,
          method: 'emitter',
          exact: true,
          truncated: !!em.truncated,
          attrs: null,
          sel: undefined,
        },
        meshError: null, truncated: !!em.truncated, exact: true,
      };
      cache.set(obj.id, { key, value });
      return value;
    }
    // 编译或运行失败：退回几何采样（并让面板能说明原因），绝不留一片空白
  }

  // —— 节点图优先：图是核心（D5），老路「图元 + 采样」只是没有图时的退化形态 ——
  if (hasGraph(obj)) {
    const r = evalGraph(obj.graph, { maxPoints: opts.limit == null ? MAX_SAMPLE_POINTS : opts.limit });
    const value = r.ok
      ? {
        geometry: null,
        sample: {
          // 手改的点是**最后一步**覆盖：图怎么算出来的都无所谓，序号对上就覆盖
          positions: hasPins(obj.pins) ? applyPinsToPositions(r.cloud.positions, obj.pins) : r.cloud.positions,
          count: r.cloud.count,
          method: 'graph',
          exact: true,
          truncated: false,
          attrs: r.cloud.attrs,
          sel: r.cloud.sel,
        },
        meshError: null, truncated: false, exact: true,
        graphNodes: r.nodes,
      }
      : { geometry: null, sample: null, meshError: r.errors.join('；'), truncated: false, exact: true };
    cache.set(obj.id, { key, value });
    return value;
  }

  let geometry = null;
  let meshError = null;
  // 采样密度是「每单位长度/面积的点数」，而导出会把 transform.scl **烘进顶点表**
  // （见 export-objects 的 applyObjectTransform），于是导出按世界尺寸采样。
  // 预览这边采的是局部几何，密度不折算就会出现「预览 330 点、游戏里 990 点」——
  // 同一个物体两个点数，正是这份文档一直在消灭的那种分岔。
  // 折算方式：局部密度 = 设定密度 × 缩放量级（几何小了，要更多「每局部单位」的点）。
  // 均匀缩放时这是精确的；各向异性缩放取三轴几何平均，是个近似（导出仍然精确）。
  const sclRaw = obj.transform && Array.isArray(obj.transform.scl) ? obj.transform.scl : [1, 1, 1];
  const sclMag = Math.cbrt(Math.abs(Number(sclRaw[0]) || 0) * Math.abs(Number(sclRaw[1]) || 0) * Math.abs(Number(sclRaw[2]) || 0));
  const densityScale = Number.isFinite(sclMag) && sclMag > 1e-6 ? sclMag : 1;
  try {
    // **可编辑网格最优先**（§7.1.3）：一旦在编辑模式里动过顶点，物体的几何就由那份网格决定，
    // 图元参数 / 网格资产 / 节点图都退为「历史」（Blender 里编辑过的立方体也不再是一个「参数化方块」）。
    const em = editableGeometryOf(obj.editMesh);
    if (em) {
      geometry = em;
    } else if (obj.type === 'mesh' && obj.meshAsset) {
      // 网格资产优先于内置图元：物体挂了资产就用资产那套几何（§4.4），
      // `params.primitive` 只是「没挂资产时用什么图元」的退路。
      const asset = findMeshAsset(obj.meshAsset);
      const g = assetGeometry(asset);
      if (!g) meshError = `网格资产不存在或已损坏：${obj.meshAsset}`;
      else geometry = g;
    } else if (obj.type === 'mesh') {
      geometry = buildPrimitiveGeometry(obj.params.primitive, obj.params);
    } else if (typeof desc.buildMesh === 'function') {
      geometry = desc.buildMesh(obj.params);
    }
  } catch (e) {
    meshError = e.message || String(e);
  }

  let sample = null;
  let truncated = false;
  if (geometry) {
    const s = obj.sampling || {};
    const out = sampleGeometry(geometry, {
      method: s.method,
      density: (Number(s.density) || 8) * densityScale,
      seed: s.seed,
      jitter: s.jitter,
      shellOnly: s.shellOnly === true,
      // 体素的精确内外判定只对**内置图元**成立：挂了网格资产的物体，它的体积
      // 不是 `params.primitive` 那个图元的体积（拿盒子的判定去填一个模型是错的）。
      // 资产网格的体素填充退化成「包围盒填充」，面板会如实标 exact=false。
      insideTest: (obj.type === 'mesh' && !obj.meshAsset)
        ? insideTestFor(obj.params.primitive, obj.params)
        : undefined,
      limit: opts.limit == null ? MAX_SAMPLE_POINTS : opts.limit,
    });
    sample = out;
    truncated = out.truncated;
  }

  // 手动钉住的点是**所有产点路径的最后一步**覆盖（§7.1）：图、发射器、几何采样三条路
  // 都要套上它。早先只在图与发射器两条路上接了，于是纯图元物体的控制点「改了不动」——
  // 钉子表里明明有 198 条记录，求值结果却一条都没用上（走查项 21 抓到的）。
  if (sample && hasPins(obj.pins)) {
    sample = { ...sample, positions: applyPinsToPositions(sample.positions, obj.pins) };
  }

  const value = {
    geometry,
    sample,
    meshError,
    truncated,
    exact: sample ? sample.exact : true,
  };
  cache.set(obj.id, { key, value });
  return value;
}

// 面板/导出要用的汇总：粒子数、是否抽稀、量化误差、体积估算
export function objectStats(obj, opts = {}) {
  const ev = evalObject(obj, opts);
  if (!ev) return { kind: 'none' };
  if (ev.meshError) return { kind: 'error', error: ev.meshError };
  if (!ev.sample) return { kind: 'error', error: '没有几何' };
  return {
    kind: 'ok',
    // 点云物体没有几何（它自己就是点），三角形/顶点数给 0 而不是崩
    triangles: ev.geometry ? ev.geometry.triangleCount : 0,
    vertices: ev.geometry ? ev.geometry.vertexCount : 0,
    particles: ev.sample.count,
    truncated: ev.truncated,
    exact: ev.exact,
    method: ev.sample.method,
  };
}

/**
 * 按层级顺序列出物体及其预览数据（结构树与视口共用）。
 * 大工程里不必给每个物体都求值：传 `eval:false` 只拿层级，调用方自己决定给谁求真值。
 */
export function collectObjectTree(ordered, opts = {}) {
  const depthOf = (obj) => {
    let d = 0;
    let cur = obj;
    const seen = new Set();
    while (cur && cur.parent != null && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = ordered.find(o => o.id === cur.parent) || null;
      d++;
    }
    return d;
  };
  return ordered.map(obj => ({
    obj,
    depth: depthOf(obj),
    eval: opts.eval === false ? null : evalObject(obj, opts),
  }));
}

// 仅测试用
export function _clearObjectEvalCache() { cache.clear(); }
