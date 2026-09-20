/* 函数对象公转 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/objects/generators.js', () => ({ evaluateFxFrame: vi.fn() }));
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

import { state } from '../../src/state/constants.js';
import {
  buildParticleIndex, buildTrackIndex, buildGroupIndex, buildOpDeltaCache,
  buildFxSclTrackCache, currentVisualDerived, currentVisual,
} from '../../src/objects/animation-eval.js';

beforeEach(() => {
  state.particles = [];
  state.tracks = [];
  state.groups = {};
  state.functions = [];
  state.time = 0;
});

describe('函数对象公转', () => {
  it('fx center (4,0,0) + orbit center (0,0,0) + rotY 180 应为 (-4,0,0)', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{ id: 'fx0', center: [4, 0, 0], vars: {}, duration: 0, st: 0 }];
    state.tracks = [
      { pr: 'center.x', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'center.y', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'center.z', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'rot.y', m: 'set', ids: ['f:fx0'], kf: [[0, 180, 3]] },
    ];
    buildParticleIndex();
    buildTrackIndex();
    buildGroupIndex();
    buildFxSclTrackCache();
    buildOpDeltaCache(0);

    const v = currentVisualDerived(p, 0);
    expect(v.pos[0]).toBeCloseTo(-4, 5);
    expect(v.pos[1]).toBeCloseTo(0, 5);
    expect(v.pos[2]).toBeCloseTo(0, 5);
  });

  it('fx 通过 pos op 位移到 (4,0,0) 时，orbit center (0,0,0) + rotY 180 也应绕原点公转', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{ id: 'fx0', center: [0, 0, 0], vars: {}, duration: 0, st: 0 }];
    state.tracks = [
      { pr: 'pos.x', m: 'op', ids: ['f:fx0'], kf: [[0, 4, 3]] },
      { pr: 'pos.y', m: 'op', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'pos.z', m: 'op', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'center.x', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'center.y', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'center.z', m: 'set', ids: ['f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'rot.y', m: 'set', ids: ['f:fx0'], kf: [[0, 180, 3]] },
    ];
    buildParticleIndex();
    buildTrackIndex();
    buildGroupIndex();
    buildFxSclTrackCache();
    buildOpDeltaCache(0);

    const v = currentVisualDerived(p, 0);
    expect(v.pos[0]).toBeCloseTo(-4, 5);
    expect(v.pos[1]).toBeCloseTo(0, 5);
    expect(v.pos[2]).toBeCloseTo(0, 5);
  });
});

describe('派生粒子缩放', () => {
  const rebuild = () => {
    buildParticleIndex();
    buildTrackIndex();
    buildGroupIndex();
    buildFxSclTrackCache();
    buildOpDeltaCache(0);
  };

  it('粒子按轴尺寸原样出，不被压成等比', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [0.8, 0.02, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{ id: 'fx0', center: [0, 0, 0], vars: {}, duration: 0, st: 0 }];
    rebuild();
    expect(currentVisualDerived(p, 0).scale).toEqual([0.8, 0.02, 1]);
  });

  it('函数对象缩放轨道只覆盖有轨道的那一轴，其余轴仍用粒子的值', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [0.8, 0.02, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{ id: 'fx0', center: [0, 0, 0], vars: {}, duration: 0, st: 0 }];
    state.tracks = [{ pr: 'scl.x', m: 'set', ids: ['f:fx0'], kf: [[0, 5, 3]] }];
    rebuild();
    const v = currentVisualDerived(p, 0);
    expect(v.scale[0]).toBe(5);
    expect(v.scale[1]).toBe(0.02);
  });

  it('视图变换：位置 = pos × viewScale + viewOffset、尺寸同样 ×viewScale（均匀，不分轴）', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [2, -3, 1], color: [1, 1, 1, 1], scale: [0.8, 0.02, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{
      id: 'fx0', center: [10, 20, 30], vars: {}, duration: 0, st: 0,
      _runtime: { view: { scale: 2.5, offset: [-1, 4, 0] } },
    }];
    rebuild();
    const v = currentVisualDerived(p, 0);
    // pos = 粒子位置 × 2.5 + (-1, 4, 0) + center(10, 20, 30)；尺寸 = 原尺寸 × 2.5（均匀）
    expect(v.pos).toEqual([14, 16.5, 32.5]);
    expect(v.scale).toEqual([2, 0.05, 2.5]);
  });

  it('视图变换缺省（没有运行时/没设过）时就是 1 / 0，行为与从前一致', () => {
    const p = { id: 'fx0:p0', fx: 'fx0', pos: [2, -3, 1], color: [1, 1, 1, 1], scale: [0.8, 0.02, 1], vel: [0, 0, 0] };
    state.particles = [p];
    state.functions = [{ id: 'fx0', center: [1, 1, 1], vars: {}, duration: 0, st: 0 }];
    rebuild();
    const v = currentVisualDerived(p, 0);
    expect(v.pos).toEqual([3, -2, 2]);
    expect(v.scale).toEqual([0.8, 0.02, 1]);
  });

  it('视图变换只作用于该函数对象的派生粒子，普通粒子不受影响', () => {
    const plain = { id: 'p1', pos: [2, -3, 1], color: [1, 1, 1, 1], scale: [0.8, 0.02, 1], vel: [0, 0, 0] };
    state.particles = [plain];
    state.functions = [{
      id: 'fx0', center: [0, 0, 0], vars: {}, duration: 0, st: 0,
      _runtime: { view: { scale: 10, offset: [100, 100, 100] } },
    }];
    state.tracks = [];
    rebuild();
    const v = currentVisual(plain);
    expect(v.pos).toEqual([2, -3, 1]);
    expect(v.scale).toEqual([0.8, 0.02, 1]);
  });
});