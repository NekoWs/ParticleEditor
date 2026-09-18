/* 欧拉角拖动连续性：跨越 ±90° 时数值不跳变翻转（不出现 ±180） */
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
  applyLocalOrbitRotation, applyLocalSpinRotation, eulerNearPrevDeg, eulerFromSpinMatrix, spinMatrix,
} from '../../src/objects/animation-eval.js';

const D2R = Math.PI / 180;

describe('欧拉角连续性：拖动越过 ±90° 不跳变翻转', () => {
  it('绕局部 Y 转 100°：从 (0,0,0) 出发得到 (0,100,0)，X/Z 不翻转 ±180', () => {
    const r = applyLocalOrbitRotation([0, 0, 0], 'Y', 100 * D2R);
    expect(r[0]).toBeCloseTo(0, 5);
    expect(r[1]).toBeCloseTo(100, 5);
    expect(r[2]).toBeCloseTo(0, 5);
    // 旋转矩阵直接与 Ry(100) 一致，表示同一旋转
    const M = spinMatrix(r, 'local');
    const m = M.m;
    const c = Math.cos(100 * D2R), s = Math.sin(100 * D2R);
    expect(m[0][0]).toBeCloseTo(c, 5);
    expect(m[0][2]).toBeCloseTo(s, 5);
    expect(m[2][0]).toBeCloseTo(-s, 5);
    expect(m[2][2]).toBeCloseTo(c, 5);
  });

  it('连续拖动越过 90°：89° → 90° → 91°，全程 X/Z 为 0', () => {
    let r = [0, 89, 0];
    r = applyLocalOrbitRotation(r, 'Y', 1 * D2R);
    expect(r[0]).toBeCloseTo(0, 5);
    expect(r[1]).toBeCloseTo(90, 5);
    expect(r[2]).toBeCloseTo(0, 5);
    r = applyLocalOrbitRotation(r, 'Y', 1 * D2R);
    expect(r[0]).toBeCloseTo(0, 5);
    expect(r[1]).toBeCloseTo(91, 5);
    expect(r[2]).toBeCloseTo(0, 5);
  });

  it('绕局部 Y 转 190° / 270°：数值按最近等价表示（270 不写成 -90）', () => {
    const norm = (v) => ((v % 360) + 360) % 360;
    const r190 = applyLocalOrbitRotation([0, 0, 0], 'Y', 190 * D2R);
    expect(r190[0]).toBeCloseTo(0, 5);
    expect(norm(r190[1])).toBeCloseTo(190, 5); // 190 等价于 -170，X/Z 为 0
    expect(r190[2]).toBeCloseTo(0, 5);
    const r270 = applyLocalOrbitRotation([0, 0, 0], 'Y', 270 * D2R);
    expect(r270[0]).toBeCloseTo(0, 5);
    expect(norm(r270[1])).toBeCloseTo(270, 5); // -90 等价于 270
    expect(r270[2]).toBeCloseTo(0, 5);
  });

  it('eulerNearPrevDeg 邻值分支：(180,80,180) + prev=(0,89,0) → 选 (0,100,0)', () => {
    const near = eulerNearPrevDeg([180, 80, 180], [0, 89, 0]);
    expect(near[0]).toBeCloseTo(0, 5);
    expect(near[1]).toBeCloseTo(100, 5);
    expect(near[2]).toBeCloseTo(0, 5);
  });

  it('自转同轨道一致：绕局部 Y 100° 时 X/Z 不翻转', () => {
    const r = applyLocalSpinRotation([0, 0, 0], 'Y', 100 * D2R);
    expect(r[0]).toBeCloseTo(0, 5);
    expect(r[1]).toBeCloseTo(100, 5);
    expect(r[2]).toBeCloseTo(0, 5);
  });

  it('eulerFromSpinMatrix 朴素值为原始分支（对照参考）', () => {
    // 朴素取值会得到 Ry(100) 的 (180,80,180) 分支——X/Z 翻转；Near 版本规避这一点
    const p = eulerFromSpinMatrix(spinMatrix([0, 100, 0], 'local'));
    expect(Math.abs(Math.abs(p[0]) - 180)).toBeLessThan(1e-4);
    expect(p[1]).toBeCloseTo(80, 4);
  });
});