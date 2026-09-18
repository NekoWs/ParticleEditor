/* 分组 scale 轨道 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/objects/generators.js', () => ({ evaluateParticleAt: vi.fn() }));
vi.mock('../../src/ui/object-tree.js', () => ({ groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/viewport/interaction.js', () => ({ rotateVector: vi.fn() }));

import { state } from '../../src/state/constants.js';
import {
  buildParticleIndex, buildTrackIndex, buildGroupIndex,
  findSetTrackFor, componentValueAt, groupScaleAt, applyGroupScale,
} from '../../src/objects/animation-eval.js';

const particle = (id, pos) => ({
  id, color: [1, 1, 1, 1], scale: [2, 2, 1], glow: false, lightLevel: 0,
  pos, vel: [0, 0, 0], life: 20, st: 0,
});

beforeEach(() => {
  state.particles = [];
  state.tracks = [];
  state.groups = {};
  state.functions = [];
  state.time = 0;
});

describe('分组缩放轨道', () => {
  it('组 scl 不改变粒子大小，只作用于成员位置', () => {
    const p0 = particle('p0', [0, 0, 0]);
    const p1 = particle('p1', [2, 0, 0]);
    state.particles = [p0, p1];
    state.groups = { g0: ['p0', 'p1'] };
    state.tracks = [
      { pr: 'scl.x', m: 'set', ids: ['g:g0'], kf: [[0, 2, 3]] },
      { pr: 'scl.y', m: 'set', ids: ['g:g0'], kf: [[0, 2, 3]] },
      { pr: 'scl.z', m: 'set', ids: ['g:g0'], kf: [[0, 2, 3]] },
    ];
    buildParticleIndex();
    buildTrackIndex();
    buildGroupIndex();

    // 粒子自身没有 scl 轨道 → 返回 null；组 scl 从对应分量的 set 轨道读取
    expect(findSetTrackFor('p0', 'scl', 'x')).toBeNull();
    expect(componentValueAt(p0, 'scl', 'x', 0)).toBe(2);
    expect(componentValueAt(p0, 'scl', 'y', 0)).toBe(2);

    // 组缩放沿组中心生效：[1,0,0] 变 [-1,0,0]（p0 无偏移则不动）
    expect(groupScaleAt('g:g0', 0)).toEqual([2, 2, 2]);
    expect(applyGroupScale(p0, [0, 0, 0], 0)).toEqual([-1, 0, 0]);
  });

  it('粒子自身 scl 覆盖组 scl', () => {
    const p0 = particle('p0', [0, 0, 0]);
    state.particles = [p0];
    state.groups = { g0: ['p0'] };
    state.tracks = [
      { pr: 'scl.x', m: 'set', ids: ['p0'], kf: [[0, 5, 3]] },
      { pr: 'scl.x', m: 'set', ids: ['g:g0'], kf: [[0, 3, 3]] },
    ];
    buildParticleIndex();
    buildTrackIndex();
    buildGroupIndex();

    expect(findSetTrackFor('p0', 'scl', 'x')).not.toBeNull();
    expect(componentValueAt(p0, 'scl', 'x', 0)).toBe(5);
  });

  it('函数对象自身 scl 覆盖组 scl（不改变大小）', () => {
    const p0 = {
      id: 'fx0:p0', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0,
      pos: [0, 0, 0], vel: [0, 0, 0], life: 20, st: 0, fx: 'fx0',
    };
    state.particles = [p0];
    state.functions = [{ id: 'fx0', center: [0, 0, 0], count: 1, vars: {}, duration: 0, st: 0 }];
    state.tracks = [
      { pr: 'scl.x', m: 'set', ids: ['f:fx0'], kf: [[0, 3, 3]] },
      { pr: 'scl.y', m: 'set', ids: ['f:fx0'], kf: [[0, 3, 3]] },
    ];
    buildParticleIndex();
    buildTrackIndex();

    expect(findSetTrackFor('fx0:p0', 'scl', 'x')).not.toBeNull();
    expect(componentValueAt(p0, 'scl', 'x', 0)).toBe(3);
  });
});