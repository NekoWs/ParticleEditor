// P3 拾取回读：解码与合并测试（假 renderer 回传 CPU 侧数组，不真跑 GPU）。
import { describe, it, expect } from 'vitest';
import { readGpuParticles, readGpuPickData } from '../../src/effects/gpu-pick.js';
import { buildEmitterComputeTSL } from '../../src/script/emit-tsl.js';
import { PARTICLE_FIELD_COUNT, PARTICLE_FIELDS } from '../../src/script/emit-wgsl.js';

const F = PARTICLE_FIELDS;

function fakeRenderer(attr) {
  return {
    backend: {
      getArrayBufferAsync: async () => attr.array.buffer.slice(0),
    },
  };
}

describe('GPU 拾取回读', () => {
  it('按扁平布局解出存活粒子位置（scale>0 才算活）', async () => {
    const built = buildEmitterComputeTSL({ placement: 'ring', count: 4, radius: 2, seed: 3 });
    const arr = /** @type {Float32Array} */ (built.attr.array);
    arr.fill(0);
    for (let i = 0; i < 4; i++) {
      const o = i * PARTICLE_FIELD_COUNT;
      arr[o + F.px] = i;
      arr[o + F.py] = 1;
      arr[o + F.pz] = 2;
      arr[o + F.scale] = i === 1 ? 0 : 2;   // 第 1 号粒子已死
    }
    const r = await readGpuParticles(fakeRenderer(built.attr), { attr: built.attr });
    expect(r.cap).toBe(4);
    expect(r.alive).toBe(3);
    expect(Array.from(r.positions)).toEqual([0, 1, 2, 2, 1, 2, 3, 1, 2]);
  });

  it('批量回读拼成点选数据（普通/加法顺序即条目顺序）', async () => {
    const a = buildEmitterComputeTSL({ placement: 'ring', count: 2, radius: 2, seed: 3 });
    const b = buildEmitterComputeTSL({ placement: 'ring', count: 2, radius: 2, seed: 4 });
    const arrA = /** @type {Float32Array} */ (a.attr.array);
    const arrB = /** @type {Float32Array} */ (b.attr.array);
    arrA.fill(0); arrB.fill(0);
    for (const arr of [arrA, arrB]) {
      for (let i = 0; i < 2; i++) {
        const o = i * PARTICLE_FIELD_COUNT;
        arr[o + F.px] = 5;
        arr[o + F.scale] = 1;
      }
    }
    const r = await readGpuPickData(fakeRenderer(a.attr), [
      { preview: { attr: a.attr }, fxId: 'A' },
      { preview: { attr: b.attr }, fxId: 'B' },
    ]);
    expect(r.count).toBe(4);
    expect(r.ids).toEqual(['A', 'A', 'B', 'B']);
    expect(r.positions.length).toBe(12);
  });

  it('无 backend / 无 attr → 空结果，不抛错', async () => {
    const r = await readGpuParticles({}, { attr: null });
    expect(r.alive).toBe(0);
    expect(r.positions.length).toBe(0);
  });
});