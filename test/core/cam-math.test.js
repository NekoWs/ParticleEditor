/* 摄像机朝向纯数学：rotToTarget 由 [pitch,yaw,roll] 反推 lookAt 目标点 */
import { describe, it, expect } from 'vitest';

import { rotToTarget } from '../../src/objects/cam-math.js';

describe('rotToTarget', () => {
  it('零旋转：target = pos + [0,0,-1]', () => {
    const t = rotToTarget([1, 2, 3], [0, 0, 0]);
    expect(t[0]).toBeCloseTo(1, 9);
    expect(t[1]).toBeCloseTo(2, 9);
    expect(t[2]).toBeCloseTo(2, 9);
  });

  it('pitch 90°：前向指向 +Y；pitch -90°：指向 -Y', () => {
    const up = rotToTarget([0, 0, 0], [90, 0, 0]);
    expect(up[0]).toBeCloseTo(0, 9);
    expect(up[1]).toBeCloseTo(1, 9);
    expect(up[2]).toBeCloseTo(0, 9);

    const down = rotToTarget([0, 0, 0], [-90, 0, 0]);
    expect(down[0]).toBeCloseTo(0, 9);
    expect(down[1]).toBeCloseTo(-1, 9);
    expect(down[2]).toBeCloseTo(0, 9);
  });

  it('yaw 90°：前向指向 -X；yaw -90°：指向 +X；yaw 180°：指向 +Z', () => {
    const left = rotToTarget([0, 0, 0], [0, 90, 0]);
    expect(left[0]).toBeCloseTo(-1, 9);
    expect(left[1]).toBeCloseTo(0, 9);
    expect(left[2]).toBeCloseTo(0, 9);

    const right = rotToTarget([0, 0, 0], [0, -90, 0]);
    expect(right[0]).toBeCloseTo(1, 9);
    expect(right[1]).toBeCloseTo(0, 9);
    expect(right[2]).toBeCloseTo(0, 9);

    const back = rotToTarget([0, 0, 0], [0, 180, 0]);
    expect(back[0]).toBeCloseTo(0, 9);
    expect(back[1]).toBeCloseTo(0, 9);
    expect(back[2]).toBeCloseTo(1, 9);
  });

  it('roll 不影响前向（绕视线自转）', () => {
    const a = rotToTarget([0, 0, 0], [30, 40, 0]);
    const b = rotToTarget([0, 0, 0], [30, 40, 120]);
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(b[1]).toBeCloseTo(a[1], 9);
    expect(b[2]).toBeCloseTo(a[2], 9);
  });

  it('组合旋转下前向长度恒为 1', () => {
    for (const rot of [[0, 0, 0], [15, 25, 35], [90, 45, 0], [-60, 30, 180], [45, -120, 0]]) {
      const t = rotToTarget([0, 0, 0], rot);
      expect(Math.hypot(t[0], t[1], t[2])).toBeCloseTo(1, 9);
    }
  });

  it('pos 平移：target = pos + 前向（前向与 pos 无关）', () => {
    const pos = [5, 6, 7];
    const rot = [45, 30, 0];
    const fwd = rotToTarget([0, 0, 0], rot);
    const t = rotToTarget(pos, rot);
    expect(t[0]).toBeCloseTo(pos[0] + fwd[0], 9);
    expect(t[1]).toBeCloseTo(pos[1] + fwd[1], 9);
    expect(t[2]).toBeCloseTo(pos[2] + fwd[2], 9);
    // 目标点相对 pos 的偏移长度仍是 1
    expect(Math.hypot(t[0] - pos[0], t[1] - pos[1], t[2] - pos[2])).toBeCloseTo(1, 9);
  });
});