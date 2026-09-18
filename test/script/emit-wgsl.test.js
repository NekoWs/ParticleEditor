// 发射器 WGSL 生成器测试：
// 1) JS 数值模型与 VM 路径逐点比对（守住「WGSL 要表达的数学」语义）；
// 2) 生成的 WGSL 字符串结构断言（守住转写不丢东西）。
import { describe, it, expect } from 'vitest';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { runProgramPreview } from '../../src/script/preview-runtime.js';
import { coerceEmitter, emitterCount } from '../../src/script/emitters.js';
import { emitterSetupModel, compileEmitterSetupWGSL } from '../../src/script/emit-wgsl.js';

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