/* UV 字段表达式求值（uv-eval） */
import { describe, it, expect } from 'vitest';
import { evalUVInto, hasUvExpressions, validateUvExpression } from '../../src/objects/uv-eval.js';

const ctx = {
  i: 3, n: 10, t: 5, dt: 0, duration: 100, life: -1, uv_x: 0.25, uv_y: 0.5,
  vars: {},
  out: { pos: [1, 2, 3], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1 },
};

describe('UV 表达式求值', () => {
  it('hasUvExpressions 检测各字段', () => {
    expect(hasUvExpressions({})).toBe(false);
    expect(hasUvExpressions({ uvStartExpr: [null, 'this.index % 4'] })).toBe(true);
    expect(hasUvExpressions({ fpsExpr: 'this.time / 20' })).toBe(true);
  });

  it('evalUVInto 混用表达式与数值字段', () => {
    const uv = {
      uvStart: [0, 0], uvSize: [16, 16], uvStep: [8, 0], fps: 4, maxFrame: 8,
      uvStartExpr: ['this.index % 4', null],
      uvSizeExpr: [null, null], uvStepExpr: ['this.time / 2', null], fpsExpr: '2.5', maxFrameExpr: '2.5',
    };
    const out = { uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0], fps: 0, maxFrame: 0 };
    evalUVInto(uv, ctx, out);
    expect(out.uvStart[0]).toBe(3);      // 3 % 4
    expect(out.uvStart[1]).toBe(0);
    expect(out.uvSize[0]).toBe(16);
    expect(out.uvStep).toEqual([3, 0]);
    expect(out.maxFrame).toBe(3);
    expect(out.fps).toBe(2.5);
  });

  it('解析错误回退到数值字段并记录错误', () => {
    const uv = {
      uvStart: [7, 0], uvSize: [16, 16], uvStep: [8, 0], fps: 4, maxFrame: 8,
      uvStartExpr: ['this.index +', null],
      uvSizeExpr: [null, null], uvStepExpr: [null, null], fpsExpr: null, maxFrameExpr: null,
    };
    const out = { uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0], fps: 0, maxFrame: 0 };
    evalUVInto(uv, ctx, out);
    expect(out.uvStart[0]).toBe(7);
    expect(validateUvExpression('this.index +')).toBeTruthy();
  });

  it('运行错误回退到数值字段', () => {
    const uv = {
      uvStart: [9, 0], uvSize: [16, 16], uvStep: [8, 0], fps: 4, maxFrame: 8,
      uvStartExpr: ['this.uv.z', null],   // vec2 无 z 分量 → 运行错误
      uvSizeExpr: [null, null], uvStepExpr: [null, null], fpsExpr: null, maxFrameExpr: null,
    };
    const out = { uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0], fps: 0, maxFrame: 0 };
    evalUVInto(uv, ctx, out);
    expect(out.uvStart[0]).toBe(9);
  });
});
