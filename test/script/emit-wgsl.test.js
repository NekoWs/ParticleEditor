// 发射器 WGSL 生成器测试：
// 1) JS 数值模型与 VM 路径逐点比对（守住「WGSL 要表达的数学」语义）；
// 2) 生成的 WGSL 字符串结构断言（守住转写不丢东西）。
import { describe, it, expect } from 'vitest';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { runProgramPreview, createPreviewRunner } from '../../src/script/preview-runtime.js';
import { coerceEmitter, emitterCount } from '../../src/script/emitters.js';
import { emitterSetupModel, compileEmitterSetupWGSL, emitterProcessModel, compileEmitterProcessWGSL } from '../../src/script/emit-wgsl.js';

function vmParticles(shape) {
  const built = compileEmitter(shape, [], {});
  expect(built.ok, built.reason || '').toBe(true);
  const r = runProgramPreview(built.source, { timeMs: 0 });
  expect(r.truncated).toBe(false);
  return r.particles;
}

// 符号零归一：VM 的 `x * 0` 会产出 ±0，数值语义相同，比对前统一成 +0
const nz = (v) => (v === 0 ? 0 : v);

describe('发射器 WGSL：setup 模型与 VM 逐点一致', () => {
  const cases = [
    ['ring', { placement: 'ring', count: 64, radius: 2, y: 0.5, seed: 7 }],
    ['ring 抖动/初速/缩放/寿命抖动', { placement: 'ring', count: 32, radius: 3, y: 0, seed: 3, jitter: 0.5, speed: 2, speedJitter: 0.5, scaleJitter: 0.3, lifeJitter: 0.4, life: 1000 }],
    ['grid', { placement: 'grid', cols: 7, rows: 5, spanX: 8, spanZ: 4, seed: 9 }],
    ['line', { placement: 'line', count: 11, length: 8, seed: 1 }],
    ['disc', { placement: 'disc', count: 50, radius: 2.5, seed: 5 }],
    ['sphere hash', { placement: 'sphere', count: 40, radius: 2, place: 'hash', seed: 6 }],
    ['sphere spiral', { placement: 'sphere', count: 40, radius: 2, place: 'spiral', turns: 3, seed: 6 }],
    ['ball', { placement: 'ball', count: 40, radius: 2, seed: 6 }],
    ['lattice', { placement: 'lattice', n: 5, sizeX: 4, sizeY: 4, sizeZ: 4, seed: 2 }],
    ['cube', { placement: 'cube', count: 40, size: 2, seed: 4 }],
    ['volume', { placement: 'volume', count: 40, size: 2, seed: 4 }],
    ['point', { placement: 'point', count: 1, seed: 4 }],
  ];
  for (const [name, shape] of cases) {
    it(`${name}：位置/初速/缩放/寿命/方向/ix/sr 与 VM 一致`, () => {
      const vm = vmParticles(shape);
      const model = emitterSetupModel(shape);
      expect(model.particles.length).toBe(vm.length);
      for (let i = 0; i < vm.length; i++) {
        const m = model.particles[i];
        const w = vm[i];
        for (const axis of [0, 1, 2]) {
          expect(nz(w.pos[axis]), `${name} i=${i} pos.${axis}`).toBe(nz(m.pos[axis]));
          expect(nz(w.vel[axis]), `${name} i=${i} vel.${axis}`).toBe(nz(m.vel[axis]));
        }
        expect(w.scale, `${name} i=${i} scale`).toBe(m.scale);
        expect(w.glow ? 1 : 0, `${name} i=${i} glow`).toBe(m.glow);
        expect(w.light, `${name} i=${i} light`).toBe(m.light);
        expect(w.life, `${name} i=${i} life`).toBe(Number.isFinite(m.life) ? Math.round(m.life) : -1);
        expect(w.cf.ix, `${name} i=${i} ix`).toBe(i);
        expect(w.cf.sr, `${name} i=${i} sr`).toBe(m.sr);
        expect(w.cf.dx, `${name} i=${i} dx`).toBe(m.dir[0]);
        expect(w.cf.dy, `${name} i=${i} dy`).toBe(m.dir[1]);
        expect(w.cf.dz, `${name} i=${i} dz`).toBe(m.dir[2]);
      }
    });
  }
});

describe('发射器 WGSL：代码结构', () => {
  it('hash 常量、结构体、count、workgroup 结构齐全', () => {
    const r = compileEmitterSetupWGSL({ placement: 'ring', count: 4096, radius: 2, y: 0 });
    expect(r.ok).toBe(true);
    expect(r.n).toBe(4096);
    expect(r.code).toContain('0x9e3779b9u');
    expect(r.code).toContain('0x85ebca6bu');
    expect(r.code).toContain('0xc2b2ae35u');
    expect(r.code).toContain('@compute @workgroup_size(64)');
    expect(r.code).toContain('const COUNT = 4096u;');
    expect(r.code).toContain('struct Particle');
    expect(r.code).toContain('var<storage, read_write> particles: array<Particle>;');
    expect(r.code).toContain('sin(6.2831853 * u)');
  });

  it('grid/lattice 的 count 按结构计数（cols×rows / n³）', () => {
    expect(compileEmitterSetupWGSL({ placement: 'grid', cols: 50, rows: 50 }).n).toBe(2500);
    expect(compileEmitterSetupWGSL({ placement: 'lattice', n: 8 }).n).toBe(512);
  });

  it('超范围参数与 coerceEmitter/emitterCount 同口径', () => {
    const em = coerceEmitter({ placement: 'ring', count: 50000 });
    expect(compileEmitterSetupWGSL({ placement: 'ring', count: 50000 }).n).toBe(emitterCount(em));
  });

  it('无抖动/无速度时按需省代码：不生成抖动块，mag 为常量 0（dir 是基础方向，始终要 hash）', () => {
    const plain = compileEmitterSetupWGSL({ placement: 'ring', count: 16, radius: 1, seed: 0 });
    expect(plain.code).not.toContain('let jr =');
    expect(plain.code).not.toContain('let jd = emitDir');
    expect(plain.code).toContain('let mag = 0.0;');
    expect(plain.code).toContain('let dir = emitDir(');
  });
});

describe('发射器 WGSL：process 模型与 VM 一致（行为子集）', () => {
  const times = [0, 50, 100, 250, 500];

  function vmSnap(shape, behaviors, opts) {
    const built = compileEmitter(shape, behaviors, opts);
    expect(built.ok, built.reason || '').toBe(true);
    const runner = createPreviewRunner(built.source, { seed: 0 });
    const snaps = [];
    for (const T of times) {
      const r = runner.advanceTo(T);
      snaps.push(r.particles.map(w => ({
        pos: w.pos.slice(), vel: w.vel.slice(), color: w.color.slice(),
        scale: w.scale, rot: w.rotation.slice(),
      })));
    }
    return snaps;
  }

  const cases = [
    ['重力+阻力+喷射', { placement: 'disc', count: 40, radius: 2, seed: 5, speed: 2 },
      [{ type: 'gravity', params: { g: 9.8 } }, { type: 'drag', params: { factor: 0.5 } }, { type: 'spray', params: { speed: 3, spread: 0.4 } }], {}],
    ['波形+自转+谱色', { placement: 'ring', count: 30, radius: 2, seed: 3 },
      [
        { type: 'wave', params: { axis: 'y', amp: 0.5, freq: 2, speed: 1 } },
        { type: 'spin', params: { axis: 'z', speed: 30 } },
        { type: 'spectrum', params: { r: 0.3, g: 0.3, b: 0.3, baseR: 0.5, baseG: 0.5, baseB: 0.5, spatial: 1.5, phase: 0.4, speed: 0.5 } },
      ], {}],
    ['数量轨道（sr 均匀登场）+ 缩放轨道', { placement: 'sphere', count: 40, radius: 2, seed: 6 }, [],
      { tracks: { 'emit.count': { kf: [[0, 10], [1000, 40]] }, 'emit.scale': { kf: [[0, 0.5], [1000, 1.5]] } } }],
    ['透明度/上色点', { placement: 'grid', cols: 6, rows: 6, spanX: 6, spanZ: 6, seed: 2 }, [],
      { tracks: { 'emit.opacity': { kf: [[0, 0.2], [500, 1]] } }, colorPoints: [{ pos: [1, 0, 1], color: '#ff0000', radius: 3, strength: 0.8 }] }],
    ['半径轨道（keys）', { placement: 'ring', count: 20, radius: 2, seed: 4 }, [],
      { tracks: { 'placement.radius': { kf: [[0, 1], [1000, 4]] } } }],
    ['效果中心轨道', { placement: 'disc', count: 20, radius: 2, seed: 4 }, [],
      { centerTracks: { 'center.x': { kf: [[0, 0], [1000, 5]] } }, centerBase: [0, 0, 0] }],
    ['正弦曲线参数（wave amp）', { placement: 'ring', count: 20, radius: 2, seed: 2 },
      [{ type: 'wave', params: { axis: 'y', amp: { type: 'sine', base: 0.2, amp: 0.3, periodMs: 800, phase: 0 }, freq: 1, speed: 1 } }], {}],
    ['层位移轨道（含静态基值）', { placement: 'disc', count: 20, radius: 2, seed: 4 }, [],
      { offset: [1, 0.5, 0], tracks: { 'offset.x': { kf: [[0, 0], [1000, 2]] } } }],
    ['层旋转（静态 rot + rot.z 轨道）', { placement: 'disc', count: 20, radius: 2, seed: 4 }, [],
      { rot: [30, 0, 0], tracks: { 'rot.z': { kf: [[0, 0], [1000, 180]] } } }],
    ['环 + 数量轨道（增量旋转）', { placement: 'ring', count: 20, radius: 2, seed: 6 }, [],
      { tracks: { 'emit.count': { kf: [[0, 5], [1000, 20]] } } }],
    ['环 + 半径轨道 + 数量轨道（fromBase）', { placement: 'ring', count: 20, radius: 2, seed: 6 }, [],
      { tracks: { 'placement.radius': { kf: [[0, 2], [1000, 4]] }, 'emit.count': { kf: [[0, 5], [1000, 20]] } } }],
  ];

  for (const [name, shape, behaviors, opts] of cases) {
    it(`${name}：各帧位置/速度/颜色/缩放/自转与 VM 一致`, () => {
      const vm = vmSnap(shape, behaviors, opts);
      for (let si = 0; si < times.length; si++) {
        // 模型原地推进：每个时刻单独跑一遍（spawn 同源，只推进到该时刻）
        const model = emitterProcessModel(shape, behaviors, opts, times.slice(0, si + 1));
        const ms = model.particles, vs = vm[si];
        expect(ms.length).toBe(vs.length);
        for (let i = 0; i < ms.length; i++) {
          for (const a of [0, 1, 2]) {
            expect(ms[i].pos[a], `t=${times[si]} i=${i} pos.${a}`).toBeCloseTo(vs[i].pos[a], 5);
            expect(ms[i].vel[a], `t=${times[si]} i=${i} vel.${a}`).toBeCloseTo(vs[i].vel[a], 5);
            expect(ms[i].color[a], `t=${times[si]} i=${i} color.${a}`).toBeCloseTo(vs[i].color[a], 5);
            expect(ms[i].rot[a], `t=${times[si]} i=${i} rot.${a}`).toBeCloseTo(vs[i].rot[a], 5);
          }
          expect(ms[i].color[3], `t=${times[si]} i=${i} alpha`).toBeCloseTo(vs[i].color[3], 5);
          expect(ms[i].scale, `t=${times[si]} i=${i} scale`).toBeCloseTo(vs[i].scale, 5);
        }
      }
    });
  }

  it('process WGSL 代码结构（fn process / uniform / select）', () => {
    const r = compileEmitterProcessWGSL(
      { placement: 'sphere', count: 40, radius: 2, seed: 6 },
      [{ type: 'gravity', params: { g: 9.8 } }],
      { tracks: { 'emit.count': { kf: [[0, 10], [1000, 40]] } } },
    );
    expect(r.ok, r.reason || '').toBe(true);
    expect(r.code).toContain('fn process');
    expect(r.code).toContain('var<uniform> frame');
    expect(r.code).toContain('select(');
    expect(r.code).toContain('p.vel = vec3<f32>(p.vel.x, p.vel.y + (');
  });

  it('跨帧状态行为生成帧前导 compute（needsPrelude），普通行为不需要', () => {
    expect(compileEmitterProcessWGSL({ placement: 'disc', count: 10 }, [], { offset: [1, 0, 0] }).needsPrelude).toBe(true);
    expect(compileEmitterProcessWGSL({ placement: 'disc', count: 10 }, [], { rot: [30, 0, 0] }).needsPrelude).toBe(true);
    expect(compileEmitterProcessWGSL({ placement: 'ring', count: 10 }, [], { tracks: { 'emit.count': { kf: [[0, 4], [1000, 10]] } } }).needsPrelude).toBe(true);
    const plain = compileEmitterProcessWGSL({ placement: 'sphere', count: 10 }, [{ type: 'gravity', params: { g: 9.8 } }]);
    expect(plain.ok).toBe(true);
    expect(plain.needsPrelude).toBe(false);
    const off = compileEmitterProcessWGSL({ placement: 'disc', count: 10 }, [], { offset: [1, 0, 0] });
    expect(off.ok).toBe(true);
    expect(off.code).toContain('fn frameAdvance');
    expect(off.code).toContain('struct FrameState');
    expect(off.code).toContain('s.offPrevX < -9000.0');
  });
});