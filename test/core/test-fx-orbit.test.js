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
  buildFxSclTrackCache, currentVisualDerived,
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