/* 旋转空间（世界/局部）轨道逻辑 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/objects/generators.js', () => ({ evaluateParticleAt: vi.fn() }));
vi.mock('../../src/ui/object-tree.js', () => ({ groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector(v, axis, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
    return [
      v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * dot * (1 - c),
      v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * dot * (1 - c),
      v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * dot * (1 - c),
    ];
  },
}));

import { orbitLocalMatrix, mat3VecArray } from '../../src/objects/animation-eval.js';

describe('旋转空间轨道', () => {
  it('局部公转：spin X 45° + 局部公转 Y 90°', () => {
    // 粒子在 (4,0,0)，spin X 45° 后局部 Y 轴 = (0, cos45, sin45)
    const M = orbitLocalMatrix([0, 90, 0], [45, 0, 0], 'local');
    const p = mat3VecArray(M, [4, 0, 0]);
    const s = Math.SQRT1_2;
    expect(p[0]).toBeCloseTo(0, 5);
    expect(p[1]).toBeCloseTo(4 * s, 5);
    expect(p[2]).toBeCloseTo(-4 * s, 5);
  });
});