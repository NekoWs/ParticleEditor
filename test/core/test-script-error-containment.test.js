/* 脚本运行时错误必须在编辑器求值路径中被捕获并回退，而不是抛成未捕获异常。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn(), groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector: vi.fn((v) => v.slice()),
}));

import { state } from '../../src/state/constants.js';
import { rebuildFunctionObject, evaluateFxFrame } from '../../src/objects/generators.js';
import { currentVisual } from '../../src/objects/animation-eval.js';

function makeFx(overrides) {
  return {
    id: 'fxErr', name: 'err', center: [0, 0, 0],
    source: '', seed: 0, vars: {},
    duration: 0, preset: null, params: null,
    fastMath: false, spinSpace: 'world', rotSpace: 'world',
    ...overrides,
  };
}

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.functions = [];
  state.selected = new Set();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.time = 0;
});

describe('脚本运行时错误回退', () => {
  it('process 引用未知变量：evaluateFxFrame 捕获并记录 fx._error，保留已存粒子值', () => {
    const fx = makeFx({ source: 'func setup() { this.spawn(); }\nfunc process() { for (const p of this.particles) { p.position = [nope, 0, 0]; } }' });
    rebuildFunctionObject(fx);
    const p = state.particles[0];
    p.pos = [5, 6, 7];
    evaluateFxFrame(fx, 0);
    expect(fx._error).toContain('unknown variable');
    expect(p.pos).toEqual([5, 6, 7]);
  });

  it('setup 引用未知变量：rebuildFunctionObject 捕获并记录 fx._error，不产生粒子', () => {
    const fx = makeFx({ source: 'func setup() { for (let i = 0; i < 3; i++) { let p = this.spawn(); p.position = [nope, 0, 0]; } }' });
    rebuildFunctionObject(fx);
    expect(fx._error).toContain('unknown variable');
    expect(state.particles.length).toBe(0);
  });

  it('setup 运行错误只上报一次：rebuild 后再 evaluateFxFrame 不重复计数', () => {
    const fx = makeFx({ source: 'func setup() {\nlet p = this.spawn()\np.position = [nope, 0, 0]\n}' });
    rebuildFunctionObject(fx);
    const errorCount = () => (fx._terminal || []).filter(e => e.kind === 'error').reduce((s, e) => s + (e.count || 1), 0);
    expect(errorCount()).toBe(1);
    evaluateFxFrame(fx, 0);
    evaluateFxFrame(fx, 0);
    expect(errorCount()).toBe(1);
  });

  it('currentVisual 在派生粒子脚本出错时返回已存储基础值而不抛出（框选路径）', () => {
    const fx = makeFx({ source: 'func setup() { this.spawn(); }\nfunc process() { for (const p of this.particles) { p.position = [nope, 0, 0]; } }' });
    state.functions = [fx];
    rebuildFunctionObject(fx);
    const p = state.particles[0];
    p.pos = [5, 6, 7];
    p.color = [0.2, 0.3, 0.4, 1];
    p.scale = [2, 2, 1];
    state.time = 0;
    const v = currentVisual(p);
    expect(v.pos).toEqual([5, 6, 7]);
    expect(v.color).toEqual([0.2, 0.3, 0.4, 1]);
    // 缩放按轴原样返回（Z 就是模型里的第三分量，粒子缩放本来只有 X/Y 两个有效分量）
    expect(v.scale).toEqual([2, 2, 1]);
  });
});