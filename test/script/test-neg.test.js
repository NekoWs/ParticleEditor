/* 一元负号求值含义（script-lang） */
import { describe, it, expect } from 'vitest';
import { evalExpression, evalExpressionValue } from '../../src/script/script-lang.js';

describe('一元负号', () => {
  it('neg scalar', () => expect(evalExpression('-3', { vars: {} })).toBe(-3));
  it('neg var', () => expect(evalExpression('-x', { vars: { x: 5 } })).toBe(-5));
  it('neg expr', () => expect(evalExpression('-(2+3)', { vars: {} })).toBe(-5));
  it('neg prec: -2^2 = (-2)^2 = 4', () => expect(evalExpression('-2^2', { vars: {} })).toBe(4));
  it('neg prec: (-2)^2 = 4', () => expect(evalExpression('(-2)^2', { vars: {} })).toBe(4));
  it('a * -b', () => expect(evalExpression('3 * -2', { vars: {} })).toBe(-6));
  it('a - -b', () => expect(evalExpression('3 - -2', { vars: {} })).toBe(5));
  it('neg vec', () => {
    const v = evalExpressionValue('-vec(1,2,3)', { vars: {} });
    expect(v).not.toBeUndefined();
    expect(v.t).toBe('vec3');
    expect(v.x).toBe(-1);
  });
  it('double neg（以空格分隔）', () => expect(evalExpression('- -3', { vars: {} })).toBe(3));
  it('sin(-x)', () => expect(Math.abs(evalExpression('sin(-PI/2)', { vars: {} }) + 1)).toBeLessThan(1e-9));
});