// TSL setup compute 生成器：结构测试（Node 里建图，不跑 GPU）。
// GPU 执行留给真机冒烟；这里守住「图能建出来、缓冲尺寸/字段布局/count 正确」。
import { describe, it, expect } from 'vitest';
import { buildEmitterSetupComputeTSL } from '../../src/script/emit-tsl.js';
import { PARTICLE_FIELDS, PARTICLE_FIELD_COUNT } from '../../src/script/emit-wgsl.js';
import { coerceEmitter, emitterCount } from '../../src/script/emitters.js';

const cases = [
  ['ring', { placement: 'ring', count: 64, radius: 2, y: 0.5, seed: 7 }],
  ['grid', { placement: 'grid', cols: 7, rows: 5, spanX: 8, spanZ: 4, seed: 9 }],
  ['disc', { placement: 'disc', count: 50, radius: 2.5, seed: 5 }],
  ['sphere spiral', { placement: 'sphere', count: 40, radius: 2, place: 'spiral', turns: 3, seed: 6 }],
  ['ball', { placement: 'ball', count: 40, radius: 2, seed: 6 }],
  ['lattice', { placement: 'lattice', n: 5, sizeX: 4, sizeY: 4, sizeZ: 4, seed: 2 }],
  ['point', { placement: 'point', count: 1, seed: 4 }],
  ['ring 抖动/速度/缩放/寿命', { placement: 'ring', count: 32, radius: 3, seed: 3, jitter: 0.5, speed: 2, speedJitter: 0.5, scaleJitter: 0.3, lifeJitter: 0.4, life: 1000 }],
];

describe('发射器 TSL：setup compute 结构', () => {
  for (const [name, shape] of cases) {
    it(`${name}：图能建出来，缓冲尺寸与 count 正确`, () => {
      const r = buildEmitterSetupComputeTSL(shape);
      const em = coerceEmitter(shape);
      expect(r.n).toBe(emitterCount(em));
      const arr = /** @type {Float32Array} */ (r.attr.array);
      expect(arr.length).toBe(r.n * PARTICLE_FIELD_COUNT);
      expect(r.attr.isStorageBufferAttribute).toBe(true);
      expect(r.computeFn.count).toBe(r.n);
      expect(r.computeFn.workgroupSize[0]).toBeGreaterThan(0);
    });
  }

  it('字段布局与模型/渲染约定一致（扁平 27 f32/粒子）', () => {
    expect(PARTICLE_FIELD_COUNT).toBe(27);
    expect(PARTICLE_FIELDS).toEqual({
      px: 0, py: 1, pz: 2,
      vx: 3, vy: 4, vz: 5,
      cr: 6, cg: 7, cb: 8, ca: 9,
      rx: 10, ry: 11, rz: 12,
      scale: 13, sx: 14, glow: 15, light: 16, life: 17, billboard: 18,
      dx: 19, dy: 20, dz: 21,
      ix: 22, sr: 23, bx: 24, by: 25, bz: 26,
    });
  });

  it('非法/超范围参数按 coerce 口径钳制', () => {
    const r = buildEmitterSetupComputeTSL({ placement: 'ring', count: 50000 });
    expect(r.n).toBe(emitterCount(coerceEmitter({ placement: 'ring', count: 50000 })));
  });
});