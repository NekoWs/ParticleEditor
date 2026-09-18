/* v12：不再有 isFxStaticScript。仅 setup（无 tick/process）的函数对象粒子在帧推进时保持不变。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 100) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn(), groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ rotateVector: vi.fn((v) => v.slice()) }));

import { state } from '../../src/state/constants.js';
import { rebuildFunctionObject, evaluateFxFrame } from '../../src/objects/generators.js';

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.functions = [];
  state.selected = new Set();
});

describe('仅 setup 的函数对象', () => {
  it('帧推进不改变 setup 生成的粒子', () => {
    const fx = {
      id: 'fxS', name: 'static', center: [0, 0, 0],
      setup: 'for (_k = 0; _k < 3; _k = _k + 1) { _p = this.spawn(); _p.position = [_k, 0, 0]; }',
      tick: '', process: '', funcs: '',
      seed: 0, vars: {}, duration: 100, preset: null, params: null,
      fastMath: false, spinSpace: 'world', rotSpace: 'world',
    };
    state.functions = [fx];
    rebuildFunctionObject(fx);
    const before = state.particles.map(p => p.pos.slice());
    evaluateFxFrame(fx, 50);
    expect(state.particles.map(p => p.pos.slice())).toEqual(before);
  });
});