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

import {
  spinMatrix, eulerFromSpinMatrix, applyLocalSpinRotation, mat3VecArray,
} from '../../src/objects/animation-eval.js';

describe('旋转空间轨道', () => {
  it('intrinsic XYZ 旋转：欧拉角转成矩阵再转回来不变，远离 gimbal lock', () => {
    const deg = [30, 40, 50];
    const back = eulerFromSpinMatrix(spinMatrix(deg, 'local'));
    expect(back[0]).toBeCloseTo(deg[0], 4);
    expect(back[1]).toBeCloseTo(deg[1], 4);
    expect(back[2]).toBeCloseTo(deg[2], 4);
  });

  it('局部 Y 旋转：先绕局部 X 倾斜 45°，再绕局部 Y 旋转 90°', () => {
    const before = [45, 0, 0];
    const after = applyLocalSpinRotation(before, 'Y', Math.PI / 2);
    const M = spinMatrix(after, 'local');
    // 局部 X 轴（before 下为 (1,0,0)）在局部 Y=90° 后应指向局部 -Z
    const rx = mat3VecArray(spinMatrix(before, 'local'), [1, 0, 0]);
    expect(rx[0]).toBeCloseTo(1, 5);
    expect(rx[1]).toBeCloseTo(0, 5);
    expect(rx[2]).toBeCloseTo(0, 5);
    // 局部 Y 轴（before 下）：世界中的方向 = Rx(45) 作用在 (0,1,0)
    const localY = mat3VecArray(spinMatrix(before, 'local'), [0, 1, 0]);
    expect(localY[0]).toBeCloseTo(0, 5);
    expect(localY[1]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(localY[2]).toBeCloseTo(Math.SQRT1_2, 5);
    // 绕该局部 Y 转 90° 后，局部 X 轴（原 (1,0,0)）转到 (0, .7071, -.7071)
    const xAfter = mat3VecArray(M, [1, 0, 0]);
    expect(xAfter[0]).toBeCloseTo(0, 4);
    expect(xAfter[1]).toBeCloseTo(Math.SQRT1_2, 4);
    expect(xAfter[2]).toBeCloseTo(-Math.SQRT1_2, 4);
  });
});