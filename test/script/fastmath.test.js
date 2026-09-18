/* 快速数学近似与 Math.* 逐个比较：误差检查。 */
import { describe, it, expect } from 'vitest';
import {
  fastSin, fastCos, fastTan, fastAsin, fastAcos, fastAtan, fastAtan2,
  fastExp, fastLog, fastPow,
} from '../../src/script/fastmath.js';

function samples(from, to, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(from + ((to - from) * i) / (n - 1));
  return out;
}

describe('fastmath 逐个比较', () => {
  it('sin/cos/tan 绝对误差 < 1e-4', () => {
    for (const x of samples(-4 * Math.PI, 4 * Math.PI, 4001)) {
      expect(Math.abs(fastSin(x) - Math.sin(x))).toBeLessThan(1e-4);
      expect(Math.abs(fastCos(x) - Math.cos(x))).toBeLessThan(1e-4);
    }
    for (const x of samples(-1.3, 1.3, 261)) {
      expect(Math.abs(fastTan(x) - Math.tan(x))).toBeLessThan(1e-4);
    }
  });

  it('exp/log/pow 相对误差 < 1e-4', () => {
    for (const x of samples(-20, 20, 2001)) {
      expect(Math.abs(fastExp(x) - Math.exp(x)) / Math.exp(x)).toBeLessThan(1e-4);
    }
    for (const x of samples(0.01, 100, 2000)) {
      expect(Math.abs(fastLog(x) - Math.log(x)) / Math.abs(Math.log(x))).toBeLessThan(1e-4);
    }
    for (const [a, b] of [[1.5, 3.2], [0.5, -2.0], [10, 0.25], [2.2, 5.5]]) {
      expect(Math.abs(fastPow(a, b) - Math.pow(a, b)) / Math.abs(Math.pow(a, b))).toBeLessThan(1e-4);
    }
  });

  it('atan/atan2/asin/acos 绝对误差 < 1e-4', () => {
    for (const x of samples(-10, 10, 2001)) {
      expect(Math.abs(fastAtan(x) - Math.atan(x))).toBeLessThan(1e-4);
    }
    for (const y of samples(-3, 3, 121)) {
      for (const x of samples(-3, 3, 121)) {
        const ref = Math.atan2(y, x);
        if (Number.isNaN(ref)) continue;
        expect(Math.abs(fastAtan2(y, x) - ref)).toBeLessThan(1e-4);
      }
    }
    for (const x of samples(-0.999, 0.999, 200)) {
      expect(Math.abs(fastAsin(x) - Math.asin(x))).toBeLessThan(1e-4);
      expect(Math.abs(fastAcos(x) - Math.acos(x))).toBeLessThan(1e-4);
    }
  });

  it('特殊输入与边界值的结果正确', () => {
    expect(fastPow(-2, 2)).toBe(Math.pow(-2, 2));
    expect(fastPow(0, -1)).toBe(Math.pow(0, -1));
    expect(fastLog(0)).toBe(-Infinity);
    expect(fastLog(-1)).toBeNaN();
    expect(fastAsin(2)).toBeNaN();
  });
});