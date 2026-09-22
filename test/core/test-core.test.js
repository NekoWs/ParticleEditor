/* 核心逻辑快速检查：表达式求值器 + 缓动与变量关键帧 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));

import { easeVal, varKfValue } from '../../src/script/easing.js';
import { evalExpression, evalExpressionValue } from '../../src/script/script-lang.js';
import { state, EASING_NONE } from '../../src/state/constants.js';

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.selected = new Set();
  state.selectedGroup = null;
  state.time = 0;
});

describe('表达式求值器', () => {
  it('sin', () => expect(Math.abs(evalExpression('sin(PI/2)', { vars: {} }) - 1)).toBeLessThan(1e-9));
  it('vec comp', () => expect(evalExpression('vec(1,2,3).x', { vars: {} })).toBe(1));
  it('vec value shape', () => {
    const v = evalExpressionValue('vec(1,2,3)', { vars: {} });
    expect(v.t).toBe('vec3');
    expect(v.x).toBe(1);
  });
  it('rotateZ 方法', () => {
    const v = evalExpressionValue('vec(1,0,0).rotateZ(PI/2)', { vars: {} });
    expect(v.t).toBe('vec3');
    expect(Math.abs(v.y - 1)).toBeLessThan(1e-9);
  });
  it('matrix circle', () => {
    let ok = true;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const p = evalExpressionValue('vec(3,0,0).rotateZ(' + a + ')', { vars: {} });
      if (Math.abs(Math.hypot(p.x, p.y) - 3) > 1e-9) ok = false;
    }
    expect(ok).toBe(true);
  });
});

describe('缓动与变量关键帧', () => {
  it('easeVal LINEAR linear', () => {
    let lin = true;
    for (let i = 0; i <= 8; i++) if (Math.abs(easeVal(i / 8, 0) - i / 8) > 1e-9) lin = false;
    expect(lin).toBe(true);
  });
  it('var kf interp / clamp / b easing', () => {
    expect(Math.abs(varKfValue([[0, 0, 3], [10, 10, 3]], 5) - 5)).toBeLessThan(1e-9);
    expect(varKfValue([[0, 0, 3], [10, 10, 3]], 20)).toBe(10);
    expect(Math.abs(varKfValue([[0, 0, 3], [10, 10, 0]], 2.5) - 2.5)).toBeLessThan(1e-9);
  });
  it('easeVal NONE 阶跃', () => {
    expect(easeVal(0, EASING_NONE)).toBe(0);
    expect(easeVal(0.999, EASING_NONE)).toBe(0);
    expect(easeVal(1, EASING_NONE)).toBe(1);
    expect(easeVal(2, EASING_NONE)).toBe(1);
  });
  it('var kf NONE 保持到下一关键帧', () => {
    const kf = [[0, 1, EASING_NONE], [10, 2, EASING_NONE]];
    expect(varKfValue(kf, 0)).toBe(1);
    expect(varKfValue(kf, 9.999)).toBe(1);
    expect(varKfValue(kf, 10)).toBe(2);
    expect(varKfValue(kf, 20)).toBe(2);
  });
});