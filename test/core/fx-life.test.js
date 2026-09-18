/* 派生粒子什么时候可见：入场时间 + 对象时长 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/objects/generators.js', () => ({ evaluateFxFrame: vi.fn() }));
vi.mock('../../src/ui/object-tree.js', () => ({ groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/viewport/interaction.js', () => ({ rotateVector: vi.fn() }));

import { fxParticleVisible } from '../../src/objects/animation-eval.js';

describe('fxParticleVisible', () => {
  const fx = { st: 10, duration: 20 };

  it('t < st 隐藏；t >= st 显示', () => {
    expect(fxParticleVisible(fx, 9, -1)).toBe(false);
    expect(fxParticleVisible(fx, 10, -1)).toBe(true);
  });

  it('对象时长到期后隐藏（duration > 0）', () => {
    expect(fxParticleVisible(fx, 29, -1)).toBe(true);
    expect(fxParticleVisible(fx, 30, -1)).toBe(false);
    expect(fxParticleVisible(fx, 99, -1)).toBe(false);
  });

  it('逐粒子寿命由运行时处理，不影响这里的可见判断', () => {
    expect(fxParticleVisible(fx, 14, 5)).toBe(true);
    expect(fxParticleVisible(fx, 15, 5)).toBe(true);
    expect(fxParticleVisible(fx, 15, -1)).toBe(true);
  });

  it('duration <= 0 视为无时长上限', () => {
    expect(fxParticleVisible({ st: 0, duration: 0 }, 999, -1)).toBe(true);
    expect(fxParticleVisible({ st: 5, duration: 0 }, 4, -1)).toBe(false);
    expect(fxParticleVisible({ st: 5, duration: 0 }, 5, -1)).toBe(true);
  });
});