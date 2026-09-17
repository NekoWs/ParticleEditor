// 发射器预览：把「导出后会是什么样」算出来给视口用（跑的就是导出的那段程序）。
//
// ## 为什么要有它
//
// 带发射器的物体有两条产点路径：几何采样（`evalObject` 走的）与发射器（只有导出走的）。
// 于是面板上有两个点数、视口画的是前者、游戏里出的是后者——用户调的是这个物体，
// 看到的却不是它。这是「所见即所得」里最刺眼的一条缺口。
//
// ## 为什么是「跑一遍导出的程序」而不是「在 JS 里再实现一遍排布与行为」
//
// 后者会产生第二份真相：两份公式迟早会漂，而且漂了之后预览会**一本正经地骗人**。
// 跑同一个程序则天然一致，代价只是慢一点（有指纹缓存兜着，只在参数变化时跑）。
//
// 这条思路在本仓库里已有先例：`generators.js` 的 `validateFunctionScript()` 就是
// 「一次性运行时 + 本地数组接 spawn + 什么都不写回」，预览用的是同一个形状
// （`runProgramPreview`）。
//
// ## 预览到哪个时刻
//
// 视口预览的 `time` 直接取时间轴播放头（`state.time`）：`all` 模式下 0 就是最终样子，
// `bursts`/`spawn` 与带行为的物体则随时间演进——拖时间轴就能看到烟花炸开，
// 与 `render.js` 里既有的「fx 粒子按 time 求值」是同一种体验。

import { compileEmitter } from './emit-compile.js';
import { runProgramPreview } from './preview-runtime.js';
import { PARTICLE_SIZE_FACTOR } from '../constants.js';

// 预览点数上限：比 MAX_SAMPLE_POINTS 小一档，因为这条路径要跑 VM，慢得多
export const MAX_EMITTER_PREVIEW = 8000;
// 跟着播放头动时的上限：播放头每动一格就重跑一次 VM，点数必须再收一档，否则拖时间轴会卡
export const MAX_EMITTER_PREVIEW_MOVING = 2000;
// 预览时刻的量化步长：与时间轴的 tick 粒度一致（50ms），避免「每帧都是新时刻」把缓存冲垮
export const PREVIEW_TIME_STEP_MS = 50;

/** 把预览时刻量化到 50ms（缓存键与重跑判据都用它）。floor 到 50ms 边界：
 *  [0,50) 显示 0 桶、[50,100) 显示 50 桶——round 会在 25ms 处跳桶（用户实测「效果 0.025s 才开始」）。 */
export function quantizePreviewTime(ms) {
  const v = Math.max(0, Number(ms) || 0);
  return Math.floor(v / PREVIEW_TIME_STEP_MS) * PREVIEW_TIME_STEP_MS;
}

/**
 * 不给时刻时用哪个时刻预览。取 600ms 这种代表性时刻：行为已经走出了形状。
 */
export function defaultPreviewTime() {
  return 600;
}

// 欧拉角（度，内旋 XYZ）→ 四元数（预览粒子自转的朝向；billboard 分支在着色器里
// 拿它转相机右/上轴，于是自转行为在广告牌上也看得见）。
export function eulerQuat(xDeg, yDeg, zDeg) {
  const d = Math.PI / 360;
  const x = xDeg * d, y = yDeg * d, z = zDeg * d;
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  return [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

/**
 * 运行时粒子 → 视口缓冲区的同形转换（发射器层专用；字段约定与 render.setPointsGeometry 一致）。
 * effect-preview 的常驻路径与 evalEmitterPreview 共用这一份，防止两处换算漂移。
 */
export function emitterParticlesChunk(particles) {
  const n = particles.length;
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 4);
  const sizes = new Float32Array(n * 3);
  const quats = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = particles[i];
    positions[i * 3] = p.pos[0]; positions[i * 3 + 1] = p.pos[1]; positions[i * 3 + 2] = p.pos[2];
    const c = p.color || [1, 1, 1, 1];
    colors[i * 4] = c[0]; colors[i * 4 + 1] = c[1]; colors[i * 4 + 2] = c[2];
    colors[i * 4 + 3] = c.length > 3 ? c[3] : 1;
    // sizes 三分量 = (四边形世界宽, 高, 广告牌标志)——与 render.setPointsGeometry 的约定一致。
    const s = (p.scale == null ? 1 : Number(p.scale)) * PARTICLE_SIZE_FACTOR;
    sizes[i * 3] = s;
    sizes[i * 3 + 1] = s;
    sizes[i * 3 + 2] = 1;
    // 自转行为写 p.rotation（度）：四元数给着色器的 billboard 分支转相机平面
    const rot = Array.isArray(p.rotation) ? p.rotation : [0, 0, 0];
    const q = eulerQuat(Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0);
    quats[i * 4] = q[0]; quats[i * 4 + 1] = q[1]; quats[i * 4 + 2] = q[2]; quats[i * 4 + 3] = q[3];
  }
  return { positions, colors, sizes, quats, count: n };
}

/**
 * 算一个带发射器的物体的预览点。
 * @param {object} obj
 * @param {{timeMs?:number, maxParticles?:number}} [opts]
 * @returns {null | {positions:Float32Array, count:number, truncated:boolean,
 *                   colors:Float32Array|null, sizes:Float32Array|null, method:string, error?:string}}
 */
export function evalEmitterPreview(obj, opts = {}) {
  if (!obj || !obj.emitter) return null;
  // 点云物体（绘制/图片导入的过渡形态）自己就带着点，没有发射器可言
  if (obj.type === 'points') return null;
  const built = compileEmitter(
    // duration 由调用方给就用它：效果块的真实长度（轨道曲线按 this.time 走，需要它）
    { ...obj.emitter, duration: Number(obj.emitter.duration) > 0 ? Number(obj.emitter.duration) : 0 },
    Array.isArray(obj.behaviors) ? obj.behaviors : [],
    {
      tracks: obj.tracks || {},
      colorPoints: obj.colorPoints || [],
      rot: obj.rot || [0, 0, 0],
      centerTracks: obj.centerTracks || {},
      centerBase: obj.centerBase || [0, 0, 0],
    },
  );
  if (!built || !built.ok || !built.source) {
    return {
      positions: new Float32Array(0), count: 0, truncated: false,
      colors: null, sizes: null, method: 'emitter', error: built && built.reason ? built.reason : '发射器编译失败',
    };
  }
  // 时刻给了就按它（跟着播放头走），没给就用代表性时刻
  const moving = opts.timeMs != null;
  const wantTime = moving ? quantizePreviewTime(opts.timeMs) : defaultPreviewTime();
  const hardCap = moving ? MAX_EMITTER_PREVIEW_MOVING : MAX_EMITTER_PREVIEW;
  const cap = Math.max(1, Math.min(
    opts.maxParticles == null ? hardCap : opts.maxParticles | 0,
    hardCap,
  ));
  let out;
  try {
    out = runProgramPreview(built.source, {
      seed: obj.emitter.seed | 0,
      timeMs: wantTime,
      maxParticles: cap,
    });
  } catch (e) {
    return {
      positions: new Float32Array(0), count: 0, truncated: false,
      colors: null, sizes: null, method: 'emitter', error: e && e.message ? e.message : String(e),
    };
  }
  const chunk = emitterParticlesChunk(out.particles);
  return { ...chunk, truncated: !!out.truncated, method: 'emitter' };
}

/** 预览签名要用的指纹：发射器 + 行为（预览时刻由调用方拼进签名） */
export function emitterPreviewKey(obj) {
  if (!obj || !obj.emitter) return null;
  return JSON.stringify([obj.emitter, obj.behaviors || []]);
}
