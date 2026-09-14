// 物体 → 生成程序：导出时的物化层（设计依据 docs/editor-v18-design.md §6.3）。
//
// 编辑器里物体是源数据，游戏里要看到的是粒子，所以导出时把每个物体编译成一段
// pdraw 脚本，作为函数对象写进 .pdrawc 现有的 `functions` section ——
// 播放端因此**一行 Kotlin 都不用改**。
//
// 本模块同时承担预算闸门（§17.3）：静态估算粒子数与指令数，超限就在导出前报错，
// 而不是等到游戏里掉帧。

import { listObjects } from './objects.js';
import { getObjectType } from './object-registry.js';
import { evalObject } from './object-eval.js';
import { compileMeshObject, MAX_PARTICLES, MAX_INSTRUCTIONS } from './compile.js';

// 预算阈值集中在这里；面板与导出共用同一个判定，避免「面板说能导、导出却报错」。
export const BUDGET = {
  maxParticles: MAX_PARTICLES,
  maxInstructions: MAX_INSTRUCTIONS,
};

/**
 * 估算一个物体的生成程序代价。
 * @returns {{ok:boolean, reason?:string, particles:number, instructions:number, chars:number}}
 */
export function estimateObject(obj, opts = {}) {
  const desc = getObjectType(obj.type);
  if (!desc) return { ok: false, reason: `未注册的类型 ${obj.type}`, particles: 0, instructions: 0, chars: 0 };
  if (desc.outputs !== 'geometry') {
    // 非几何物体（脚本/文字/音频句柄）不产生生成程序
    return { ok: true, particles: 0, instructions: 0, chars: 0, skipped: true };
  }
  const ev = evalObject(obj, opts);
  if (!ev) return { ok: false, reason: '没有几何', particles: 0, instructions: 0, chars: 0 };
  if (ev.meshError) return { ok: false, reason: ev.meshError, particles: 0, instructions: 0, chars: 0 };
  if (!ev.sample || ev.sample.count === 0) {
    return { ok: false, reason: '采样结果为空', particles: 0, instructions: 0, chars: 0 };
  }
  const r = compileMeshObject(obj, ev.geometry, ev.sample, {
    maxParticles: opts.maxParticles == null ? BUDGET.maxParticles : opts.maxParticles,
  });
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

  for (const obj of listObjects()) {
    const est = estimateObject(obj, opts);
    if (!est.ok) {
      errors.push(`${obj.id} ${obj.name || ''}: ${est.reason}`);
      continue;
    }
    if (est.skipped) continue;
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
