/* 防改坏：this.time / this.duration 驱动的颜色 alpha 要随帧变化（v12 spawn 模型）。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 200) }));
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
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.time = 0;
});

describe('this.time / this.duration 驱动 alpha', () => {
  it('process 逐帧写 p.color.a，alpha 随 t 线性变化（0 → 1）', () => {
    const fx = {
      id: 'fxT', name: 'time alpha', center: [0, 0, 0],
      source: 'func setup() { this.spawn(); }\nfunc process() { for (const p of this.particles) { p.color = [1, 1, 1, this.time / this.duration]; } }',
      seed: 0, vars: {}, duration: 200, preset: null, params: null,
      fastMath: false, spinSpace: 'world', rotSpace: 'world',
    };
    state.functions = [fx];
    rebuildFunctionObject(fx);

    evaluateFxFrame(fx, 0);
    expect(state.particles[0].color[3]).toBe(0);
    evaluateFxFrame(fx, 100);
    expect(state.particles[0].color[3]).toBeCloseTo(0.5, 9);
    evaluateFxFrame(fx, 150);
    expect(state.particles[0].color[3]).toBeCloseTo(0.75, 9);
  });
});