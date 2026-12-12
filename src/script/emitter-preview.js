// 发射器层预览共享件：运行时粒子 → 视口缓冲区换算、模型侧打帧时刻取整（50ms 一档）。
// 预览点由 effect-preview 的常驻运行时跑 compileEmitter 同一段程序算，这里不重复实现排布与行为。

import { PARTICLE_SIZE_FACTOR } from '../state/constants.js';

// 预览时刻取整的步长：与时间轴的 tick 粒度一致（50ms），避免「每帧都是新时刻」把缓存冲垮
export const PREVIEW_TIME_STEP_MS = 50;

/** 预览时刻取整到 50ms（缓存键与重跑判据）。floor 到 50ms 边界：round 会在 25ms 处跳桶，效果会从 0.025s 才出现。 */
export function quantizePreviewTime(ms) {
  const v = Math.max(0, Number(ms) || 0);
  return Math.floor(v / PREVIEW_TIME_STEP_MS) * PREVIEW_TIME_STEP_MS;
}

// 局部轴依次右乘，世界轴依次左乘，与播放端自转顺序一致。
export function eulerQuat(xDeg, yDeg, zDeg, space = 'world') {
  const d = Math.PI / 360;
  const x = xDeg * d, y = yDeg * d, z = zDeg * d;
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  if (space === 'local') return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
  return [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

// 粒子颜色写进预览颜色缓冲（发射器层与脚本层共用；颜色缺 alpha 时补 1）
export function particleColorInto(colors, i, p) {
  const c = p.color || [1, 1, 1, 1];
  colors[i * 4] = c[0]; colors[i * 4 + 1] = c[1]; colors[i * 4 + 2] = c[2];
  colors[i * 4 + 3] = c.length > 3 ? c[3] : 1;
}

// 发射器和脚本层的运行时粒子共用这套视口缓冲。
export function emitterParticlesChunk(particles, scriptLayer = false) {
  const n = particles.length;
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 4);
  const sizes = new Float32Array(n * 3);
  const quats = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = particles[i];
    positions[i * 3] = p.pos[0]; positions[i * 3 + 1] = p.pos[1]; positions[i * 3 + 2] = p.pos[2];
    particleColorInto(colors, i, p);
    // sizes 三分量 = (四边形世界宽, 高, 广告牌标志)——与 render.setPointsGeometry 的约定一致。
    const scale = p.scale ?? 1;
    sizes[i * 3] = (Array.isArray(scale) ? scale[0] : scale) * PARTICLE_SIZE_FACTOR;
    sizes[i * 3 + 1] = (Array.isArray(scale) ? scale[1] : scale) * PARTICLE_SIZE_FACTOR;
    sizes[i * 3 + 2] = p.billboard === false ? 0 : 1;   // 脚本可关广告牌（p.billboard=false），不要写死 1
    // 播放端脚本的广告牌由相机定向；固定朝向粒子才读三轴自转。
    const rot = p.rotation;
    if ((scriptLayer && p.billboard !== false) || !Array.isArray(rot) || !(rot[0] || rot[1] || rot[2])) {
      quats[i * 4 + 3] = 1;
      continue;
    }
    const q = eulerQuat(Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0, p.spinSpace);
    quats[i * 4] = q[0]; quats[i * 4 + 1] = q[1]; quats[i * 4 + 2] = q[2]; quats[i * 4 + 3] = q[3];
  }
  return { positions, colors, sizes, quats, count: n };
}
