import { beforeEach, describe, expect, it } from 'vitest';
import { state } from '../../src/state/constants.js';
import { buildParticleIndex, buildTrackIndex, buildGroupIndex, componentValueAt, particlePosition,
  particleValueAt, velOffsetAt, trackIntegral } from '../../src/objects/animation-eval.js';

function rebuild() {
  buildParticleIndex();
  buildTrackIndex();
  buildGroupIndex();
}
const track = (axis, mode, ids, kf) => ({ pr: 'vel.' + axis, m: mode, ids, kf });
const particle = id => ({ id, st: 25, pos: [3, 4, 5], vel: [1, 2, -1], scale: [1, 1, 1], color: [1, 1, 1, 1] });

beforeEach(() => {
  state.particles = ['only', 'grouped', 'text', 'free'].map(particle);
  state.groups = { A: ['grouped'], B: ['grouped'] };
  state.texts = [{ id: 'words', chars: [{ particles: ['grouped', 'text'] }] }];
  state.tracks = [];
});

describe('普通粒子速度与全局毫秒位移', () => {
  it('同组粒子共享 OP 和积分样本时分别使用自己的基础速度', () => {
    const [a, b] = state.particles;
    a.vel[0] = 0.1;
    b.vel[0] = -0.25;
    state.groups = { A: [a.id, b.id], B: [a.id, b.id] };
    state.tracks = [track('x', 'op', ['g:A', 'g:B'], [[0, 0.5]])];
    rebuild();
    expect(velOffsetAt(a, 100)[0]).toBe(60);
    expect(velOffsetAt(b, 100)[0]).toBe(25);
    expect(componentValueAt(a, 'vel', 'x', 100)).toBe(0.6);
    expect(componentValueAt(b, 'vel', 'x', 100)).toBe(0.25);
  });

  it('非空自身 SET 优先，其次按组/文字登记顺序；任一 OP 的重叠目标只命中一次', () => {
    state.tracks = [
      track('x', 'set', ['t:words'], [[0, 9]]),
      track('x', 'set', ['g:B'], [[0, 8]]),
      track('x', 'set', ['g:A', 'only'], [[0, 4]]),
      track('x', 'op', ['grouped', 'g:A', 'g:B', 't:words', 'grouped'], [[0, 1]]),
      track('x', 'op', ['grouped', 'only'], [[0, -2]]),
      track('x', 'set', ['grouped'], []),
      track('x', 'set', ['g:A'], []),
      track('y', 'set', ['grouped'], [[0, 5]]),
      track('y', 'set', ['g:B'], [[0, 8]]),
      track('y', 'set', ['grouped'], [[0, 7]]),
      track('y', 'op', ['grouped'], [[0, 1]]),
      track('z', 'op', ['g:B', 'text'], [[0, 2]]),
    ];
    rebuild();
    const expected = [[2, 2, -1], [3, 8, 1], [10, 2, 1], [1, 2, -1]];
    for (const [i, p] of state.particles.entries()) {
      expect(particleValueAt(p, 'vel', 50)).toEqual(expected[i]);
      expect(velOffsetAt(p, 50)).toEqual(expected[i].map(v => 50 * v));
    }
    const grouped = state.particles[1];
    state.groups.A = [];
    buildGroupIndex();
    expect(componentValueAt(grouped, 'vel', 'x', 50)).toBe(7);
  });

  it('SET 覆盖基础速度，各 OP 独立分段积分；st 不重置时钟，关键帧以外保持端点', () => {
    const p = state.particles[0];
    state.tracks = [
      track('x', 'set', ['only'], [[50, 1], [100, 3, 0]]),
      track('x', 'op', ['only'], [[25, -1], [75, 1]]),
    ];
    rebuild();
    const expected = [[0,0], [25,0], [50,12.5], [75,62.5], [100,150], [125,250]];
    for (const [ms, dx] of expected) {
      expect(velOffsetAt(p, ms)).toEqual([dx, 2 * ms, -ms || 0]);
      expect(particlePosition(p, ms)[0] + velOffsetAt(p, ms)[0]).toBe(3 + dx);
    }
    state.tracks[0].kf[1][1] = 5;
    rebuild();
    expect(velOffsetAt(p, 100)[0]).toBe(200);
    expect(trackIntegral(track('x', 'set', [], [[-100, -2], [100, 2]]), 50)).toBe(25);
  });
});
