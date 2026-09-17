// 发射器层预览的共享件：运行时粒子 → 视口缓冲区换算（emitterParticlesChunk），
// 与模型侧打帧用的时刻量化（quantizePreviewTime，50ms 桶）。
//
// 「算预览点」这件事由 effect-preview 的常驻增量运行时负责（跑 compileEmitter 产出的
// 同一段程序）；这里**不**再重新实现排布与行为——两份公式迟早会漂，漂了之后预览会
// 一本正经地骗人。

import { PARTICLE_SIZE_FACTOR } from '../constants.js';

// 跟着播放头动时的点数上限：播放头每动一格就重跑一次 VM，点数必须收一档，否则拖时间轴会卡
export const MAX_EMITTER_PREVIEW_MOVING = 2000;
// 预览时刻的量化步长：与时间轴的 tick 粒度一致（50ms），避免「每帧都是新时刻」把缓存冲垮
export const PREVIEW_TIME_STEP_MS = 50;

/** 把预览时刻量化到 50ms（缓存键与重跑判据都用它）。floor 到 50ms 边界：
 *  [0,50) 显示 0 桶、[50,100) 显示 50 桶——round 会在 25ms 处跳桶（用户实测「效果 0.025s 才开始」）。 */
export function quantizePreviewTime(ms) {
  const v = Math.max(0, Number(ms) || 0);
  return Math.floor(v / PREVIEW_TIME_STEP_MS) * PREVIEW_TIME_STEP_MS;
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
 * effect-preview 的常驻路径用它做换算，防止两处字段换算漂移。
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
    sizes[i * 3 + 2] = p.billboard === false ? 0 : 1;   // 脚本可关广告牌（p.billboard=false），不要写死 1
    // 自转行为写 p.rotation（度）：四元数给着色器的 billboard 分支转相机平面
    const rot = Array.isArray(p.rotation) ? p.rotation : [0, 0, 0];
    const q = eulerQuat(Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0);
    quats[i * 4] = q[0]; quats[i * 4 + 1] = q[1]; quats[i * 4 + 2] = q[2]; quats[i * 4 + 3] = q[3];
  }
  return { positions, colors, sizes, quats, count: n };
}