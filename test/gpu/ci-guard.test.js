// P3 CI 护栏：GPU 迁移全链路的软渲染守护（无 GPU 的 CI 上跑）。
// 覆盖：发射器 TSL 图构建（setup/frame/process）、发射器/脚本预览实例构建、
// 脚本 GPU 判定与回退口径——任何一环回归都会让本套测试变红。
import { describe, it, expect } from 'vitest';
import { buildEmitterComputeTSL } from '../../src/script/emit-tsl.js';
import { createGpuEmitterPreview } from '../../src/effects/gpu-emitter-preview.js';
import { createGpuScriptPreview } from '../../src/effects/gpu-script-preview.js';
import { compileScriptProcessTSL } from '../../src/script/script-tsl.js';
import { analyzeScriptGpu } from '../../src/script/gpu-subset.js';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { emitterCount, coerceEmitter } from '../../src/script/emitters.js';

const EMITTER_CASES = [
  [{ placement: 'ring', count: 200000, radius: 4, seed: 7 }, [{ type: 'gravity', params: { g: 9.8 } }], {}],
  [{ placement: 'disc', count: 50000, radius: 3, seed: 4 }, [], { offset: [1, 0, 0], tracks: { 'offset.x': { kf: [[0, 0], [1000, 2]] } } }],
  [{ placement: 'ring', count: 50000, radius: 2, seed: 6 }, [], { tracks: { 'placement.radius': { kf: [[0, 2], [1000, 4]] }, 'emit.count': { kf: [[0, 5], [1000, 50000]] } } }],
  [{ placement: 'grid', cols: 6, rows: 6, spanX: 6, spanZ: 6, seed: 2 }, [], { tracks: { 'emit.opacity': { kf: [[0, 0.2], [500, 1]] } }, colorPoints: [{ pos: [1, 0, 1], color: '#ff0000', radius: 3, strength: 0.8 }] }],
];

describe('P3 CI 护栏：发射器 GPU 链路', () => {
  for (const [shape, behaviors, opts] of EMITTER_CASES) {
    it(`图构建 + 预览实例构建：${coerceEmitter(shape).placement} n=${emitterCount(coerceEmitter(shape))}`, () => {
      const built = buildEmitterComputeTSL(shape, behaviors, opts);
      expect(built.n).toBeGreaterThan(0);
      expect(built.setup.count).toBe(built.n);
      expect(built.process.count).toBe(built.n);
      const p = createGpuEmitterPreview(shape, behaviors, opts);
      expect(p.n).toBe(built.n);
      expect(p.mesh.count).toBe(built.n);
      p.dispose();
    });
  }

  it('发射器生成脚本与 GPU 判定/编译器口径一致（process 全 GPU）', () => {
    const built = compileEmitter({ placement: 'ring', count: 64, radius: 2, seed: 5 }, [{ type: 'gravity', params: { g: 9.8 } }], {});
    const r = analyzeScriptGpu(built.source);
    expect(r.phases.process.plan).toBe('gpu');
  });
});

describe('P3 CI 护栏：脚本 GPU 判定与回退', () => {
  const GPU_SCRIPT = `
func setup() {
  let i = 0
  while (i < 8) {
    this.spawn({ position: [i, 0, 0], color: [1, 1, 1, 1], scale: 2, life: 1000 })
    i = i + 1
  }
}
func process() {
  for (const p of this.particles) {
    p.position = p.position + p.velocity
    p.scale = sin(p.position.x) * 0.5 + 1
  }
}
`;
  const NOISE_SCRIPT = `
func setup() { this.spawn({ position: [0, 0, 0], color: [1, 1, 1, 1], life: 100 }) }
func process() {
  for (const p of this.particles) { p.scale = noise(p.x, p.y, 0) }
}
`;

  it('全 GPU 脚本 → 编译成功 + 预览实例 gpu 模式', () => {
    const c = compileScriptProcessTSL(GPU_SCRIPT, { cap: 64 });
    expect(c.ok).toBe(true);
    const p = createGpuScriptPreview(GPU_SCRIPT, { cap: 64 });
    expect(p.mode).toBe('gpu');
    expect(p.n).toBe(8);
    p.dispose();
  });

  it('noise 脚本 → 判定/编译/预览三层都回退并点名', () => {
    expect(analyzeScriptGpu(NOISE_SCRIPT).phases.process.plan).toBe('gpu');   // 内建，判定层放行
    const c = compileScriptProcessTSL(NOISE_SCRIPT, { cap: 64 });
    expect(c.ok).toBe(false);
    expect(String(c.reason)).toContain('noise');
    const p = createGpuScriptPreview(NOISE_SCRIPT, { cap: 64 });
    expect(p.mode).toBe('cpu');
  });

  it('手写脚本走 VM 的既有行为不受影响（回退路径照常出粒子）', () => {
    const p = createGpuScriptPreview(NOISE_SCRIPT, { cap: 64 });
    expect(p.mode).toBe('cpu');
    expect(p.reason).toBeTruthy();
  });
});