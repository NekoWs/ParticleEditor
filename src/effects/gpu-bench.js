// 20w 粒子帧耗时基准（P1 验收：播放/拖动帧耗时 P95 ≤ 6.25ms）。
// 只能在浏览器里跑（WebGPU + 渲染器 + 预览管线），由 main.js 的 DEV 调试桥挂到
// window.__benchGpu20w。用法：
//   npm run dev 打开应用后，在控制台执行 __benchGpu20w()（或 __benchGpu20w({count:100000, layers:2, frames:300})）
// 基准临时把 state.effects 换成「N 个 10w 圆环 + 重力/自转」的合成效果，逐帧推进时间轴并
// 走完整 refreshEffectPreview + render，按性能时间戳取帧耗时；结束后恢复原状态。
// 口径说明：循环里不经过 rAF，WebGPU 队列自然反压，墙钟耗时 ≈ CPU 派发 + GPU 吞吐，
// 是「不丢帧能跑多快」的近似；与真机高刷屏的显示帧率分开看。

import { state } from '../state/constants.js';
import { defaultEmitterLayer } from './effect-model.js';

/** 构造基准效果：layers 个 count 粒子环，带重力与自转（保证每帧 process 都有真活干） */
export function makeBenchEffect({ layers = 2, count = 100000, durationMs = 10000 } = {}) {
  const fx = {
    id: '__bench20w',
    name: '基准20w',
    center: [0, 0, 0],
    start: 0,
    duration: durationMs,
    tracks: {},
    layers: [],
  };
  for (let i = 0; i < layers; i++) {
    const layer = defaultEmitterLayer('环' + (i + 1));
    layer.placement = { type: 'ring', params: { count, radius: 3 + i, y: 0 } };
    layer.behaviors = [
      { type: 'gravity', params: { g: 2 } },
      { type: 'spin', params: { axis: 'y', speed: 12 } },
    ];
    layer.blend = i % 2 === 0 ? 'normal' : 'additive';
    fx.layers.push(layer);
  }
  return fx;
}

function pct(samples, p) {
  const sorted = [...samples].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[i] || 0;
}

function stats(samples) {
  const mean = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length);
  return { p95: pct(samples, 0.95), mean, max: Math.max(0, ...samples), samples: samples.length };
}

/**
 * 跑基准。
 * @param {{renderer:object, scene:object, camera:object, refresh:function, layers?:number, count?:number, durationMs?:number, frames?:number}} deps
 * @returns {{gpu:boolean, total:number, targetMs:number, ok:boolean, note:string, play:{p95:number,mean:number,max:number,samples:number}, scrub:{p95:number,mean:number,max:number,samples:number}}}
 */
export function runGpuEmitterBench(deps) {
  const { renderer, scene, camera, refresh } = deps;
  const layers = deps.layers || 2;
  const count = deps.count || 100000;
  const durationMs = deps.durationMs || 10000;
  const frames = deps.frames || 300;
  const backend = /** @type {any} */ (renderer.backend);
  const gpu = !!(backend && backend.isWebGPUBackend);
  const fx = makeBenchEffect({ layers, count, durationMs });
  const savedEffects = state.effects;
  const savedSel = state.selectedEffectId;
  const savedTime = state.time;
  const runMode = (mode) => {
    const samples = [];
    let t = 0;
    for (let i = 0; i < frames; i++) {
      if (mode === 'scrub') t = Math.floor(Math.random() * durationMs);
      else { t += 50; if (t > durationMs) t = 0; }
      state.time = t;
      const t0 = performance.now();
      refresh();
      renderer.render(scene, camera);
      samples.push(performance.now() - t0);
    }
    return stats(samples);
  };
  let play, scrub;
  try {
    state.effects = [fx];
    state.selectedEffectId = fx.id;
    state.time = 0;
    refresh();   // 预热：建 GPU 预览实例 + 首帧
    play = runMode('play');
    scrub = runMode('scrub');
  } finally {
    state.effects = savedEffects;
    state.selectedEffectId = savedSel;
    state.time = savedTime;
    refresh();
  }
  const worst = Math.max(play.p95, scrub.p95);
  return {
    gpu,
    total: layers * count,
    play,
    scrub,
    ok: gpu && worst <= 6.25,
    targetMs: 6.25,
    note: gpu ? '' : '后端不是 WebGPU（或未初始化），跑的是 VM 路径，数据不作验收',
  };
}