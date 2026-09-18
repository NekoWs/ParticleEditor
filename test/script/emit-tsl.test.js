// TSL setup/process compute 生成器：结构测试（Node 里建图，不跑 GPU）。
// GPU 执行留给真机冒烟；这里守住「图能建出来、缓冲尺寸/字段布局/count 正确」。
import { describe, it, expect } from 'vitest';
import { buildEmitterSetupComputeTSL, buildEmitterComputeTSL, FRAME_FIELDS, FRAME_FIELD_COUNT } from '../../src/script/emit-tsl.js';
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

describe('发射器 TSL：process compute 结构', () => {
  const processCases = [
    ['重力（无跨帧状态）', { placement: 'disc', count: 40, radius: 2, seed: 5, speed: 2 },
      [{ type: 'gravity', params: { g: 9.8 } }, { type: 'drag', params: { factor: 0.5 } }], {}, false],
    ['数量+缩放轨道（gate）', { placement: 'sphere', count: 40, radius: 2, seed: 6 }, [],
      { tracks: { 'emit.count': { kf: [[0, 10], [1000, 40]] }, 'emit.scale': { kf: [[0, 0.5], [1000, 1.5]] } } }, false],
    ['层位移轨道', { placement: 'disc', count: 20, radius: 2, seed: 4 }, [],
      { offset: [1, 0.5, 0], tracks: { 'offset.x': { kf: [[0, 0], [1000, 2]] } } }, true],
    ['层旋转', { placement: 'disc', count: 20, radius: 2, seed: 4 }, [],
      { rot: [30, 0, 0], tracks: { 'rot.z': { kf: [[0, 0], [1000, 180]] } } }, true],
    ['环 + 数量轨道（增量）', { placement: 'ring', count: 20, radius: 2, seed: 6 }, [],
      { tracks: { 'emit.count': { kf: [[0, 5], [1000, 20]] } } }, true],
    ['环 + 半径 + 数量轨道（fromBase）', { placement: 'ring', count: 20, radius: 2, seed: 6 }, [],
      { tracks: { 'placement.radius': { kf: [[0, 2], [1000, 4]] }, 'emit.count': { kf: [[0, 5], [1000, 20]] } } }, true],
    ['上色点 + 透明度 + 中心轨道', { placement: 'grid', cols: 6, rows: 6, spanX: 6, spanZ: 6, seed: 2 }, [],
      { tracks: { 'emit.opacity': { kf: [[0, 0.2], [500, 1]] } }, colorPoints: [{ pos: [1, 0, 1], color: '#ff0000', radius: 3, strength: 0.8 }], centerTracks: { 'center.x': { kf: [[0, 0], [1000, 5]] } } }, false],
    ['正弦曲线参数（wave amp）', { placement: 'ring', count: 20, radius: 2, seed: 2 },
      [{ type: 'wave', params: { axis: 'y', amp: { type: 'sine', base: 0.2, amp: 0.3, periodMs: 800, phase: 0 }, freq: 1, speed: 1 } }], {}, false],
  ];
  for (const [name, shape, behaviors, opts, wantsFrame] of processCases) {
    it(`${name}：图能建出来，帧前导按需生成`, () => {
      const r = buildEmitterComputeTSL(shape, behaviors, opts);
      expect(r.n).toBe(emitterCount(coerceEmitter(shape)));
      expect(r.process.count).toBe(r.n);
      expect(r.attr.array.length).toBe(r.n * PARTICLE_FIELD_COUNT);
      expect(r.needsFrame).toBe(wantsFrame);
      expect(!!r.frame).toBe(wantsFrame);
      const fa = /** @type {Float32Array} */ (r.frameAttr.array);
      expect(fa.length).toBe(FRAME_FIELD_COUNT);
      expect(r.setup.count).toBe(r.n);
    });
  }

  it('帧状态布局与 WGSL 版字段顺序一致（21 f32）', () => {
    expect(FRAME_FIELD_COUNT).toBe(21);
    expect(FRAME_FIELDS).toEqual({
      offPrevX: 0, offPrevY: 1, offPrevZ: 2,
      rotPrevX: 3, rotPrevY: 4, rotPrevZ: 5,
      ringPrevC: 6, ctfVal: 7,
      offDX: 8, offDY: 9, offDZ: 10,
      rotSinX: 11, rotCosX: 12, rotSinY: 13, rotCosY: 14, rotSinZ: 15, rotCosZ: 16,
      ocX: 17, ocY: 18, ocZ: 19,
      ringDelta: 20,
    });
  });
});