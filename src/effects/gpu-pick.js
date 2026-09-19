// P3 拾取：GPU 预览粒子的点选回读（只在点选时回读一次，不每帧读）。
// 用 renderer.backend.getArrayBufferAsync(attr) 把粒子存储缓冲拉回 CPU，
// 按扁平 27 f32 布局解出存活粒子（scale>0）的位置与所属效果/层，供视口点选合并。

import { PARTICLE_FIELDS, PARTICLE_FIELD_COUNT } from '../script/emit-wgsl.js';

const F = PARTICLE_FIELDS;

/**
 * 回读一个 GPU 预览实例的存活粒子位置。
 * @param {object} renderer WebGPURenderer（backend 需有 getArrayBufferAsync）
 * @param {{attr?:object, stride?:number}} preview GPU 预览实例（含 attr 与每粒子步长）
 * @returns {Promise<{positions:Float32Array, alive:number, cap:number}>}
 */
export async function readGpuParticles(renderer, preview) {
  const backend = /** @type {any} */ (renderer && renderer.backend);
  if (!preview || !preview.attr || !backend || typeof backend.getArrayBufferAsync !== 'function') {
    return { positions: new Float32Array(0), alive: 0, cap: 0 };
  }
  const buf = await backend.getArrayBufferAsync(preview.attr);
  const data = new Float32Array(buf);
  const stride = Math.max(PARTICLE_FIELD_COUNT, Number(preview.stride) || 0);
  const cap = Math.floor(data.length / stride);
  const positions = new Float32Array(cap * 3);
  let alive = 0;
  for (let i = 0; i < cap; i++) {
    const o = i * stride;
    if (!(data[o + F.scale] > 0.0001)) continue;
    positions[alive * 3] = data[o + F.px];
    positions[alive * 3 + 1] = data[o + F.py];
    positions[alive * 3 + 2] = data[o + F.pz];
    alive++;
  }
  return { positions: positions.subarray(0, alive * 3), alive, cap };
}

/**
 * 回读一批 GPU 预览实例并拼成点选数据（普通组在前、加法组在后，与绘制顺序一致）。
 * @param {object} renderer
 * @param {Array<{preview:object, fxId:string}>} entries
 * @returns {Promise<{positions:Float32Array, ids:string[], count:number}>}
 */
export async function readGpuPickData(renderer, entries) {
  const chunks = [];
  let count = 0;
  for (const ent of entries || []) {
    if (!ent || !ent.preview) continue;
    const r = await readGpuParticles(renderer, ent.preview);
    chunks.push({ r, id: ent.fxId });
    count += r.alive;
  }
  const positions = new Float32Array(count * 3);
  const ids = new Array(count).fill(null);
  let off = 0;
  for (const ch of chunks) {
    positions.set(ch.r.positions, off * 3);
    for (let i = 0; i < ch.r.alive; i++) ids[off + i] = ch.id;
    off += ch.r.alive;
  }
  return { positions, ids, count };
}