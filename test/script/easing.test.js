/* easing.js：贝塞尔缓动、预设缓动表、easeInOut 与变量关键帧插值。 */
import { describe, it, expect } from 'vitest';

import {
  cubicBezierX, cubicBezierY, cubicBezier, easeVal, easeInOut, varKfValue,
} from '../../src/script/easing.js';
import { EASING_NONE } from '../../src/script/easing-constants.js';
import { EASINGS } from '../../src/state/constants.js';

describe('cubicBezierX/Y', () => {
  it('端点固定 0/1，对称控制点下中点可解析', () => {
    for (const [x1, x2] of [[0, 1], [0.42, 0.58], [1, 0]]) {
      expect(cubicBezierX(0, x1, x2)).toBeCloseTo(0, 12);
      expect(cubicBezierX(1, x1, x2)).toBeCloseTo(1, 12);
      expect(cubicBezierY(0, x1, x2)).toBeCloseTo(0, 12);
      expect(cubicBezierY(1, x1, x2)).toBeCloseTo(1, 12);
    }
    // x1=0, x2=1 时 X(t) = −2t³ + 3t²，四分之一点 0.15625
    expect(cubicBezierX(0.25, 0, 1)).toBeCloseTo(0.15625, 12);
  });
});

describe('cubicBezier', () => {
  it('对角控制点（x1=y1 且 x2=y2）直接返回 t', () => {
    for (const t of [0, 0.1, 0.37, 0.5, 0.83, 1]) {
      expect(cubicBezier(t, 0, 0, 1, 1)).toBe(t);          // LINEAR
      expect(cubicBezier(t, 0.42, 0.42, 0.8, 0.8)).toBe(t);
    }
  });

  it('非线性曲线过两端且单调不减', () => {
    const curve = (t) => cubicBezier(t, 0.42, 0, 1, 1);
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBeCloseTo(1, 12);
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const v = curve(i / 100);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it('带超调的控制点也能求值且有限', () => {
    for (let i = 0; i <= 100; i++) {
      const t = i / 100;
      const v = cubicBezier(t, 0.25, -0.61, 0.44, 0.99); // EASE_OUT_ELASTIC 允许超调
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-0.5);
      expect(v).toBeLessThanOrEqual(1.5);
    }
  });
});

describe('easeVal', () => {
  it('LINEAR（下标 0）是恒等，未知下标回退 LINEAR', () => {
    for (const t of [0, 0.125, 0.5, 0.9, 1]) expect(easeVal(t, 0)).toBe(t);
    expect(easeVal(0.5, 99)).toBe(0.5);
  });

  it('EASING_NONE 阶跃：<1 取 0，≥1 取 1', () => {
    expect(easeVal(0, EASING_NONE)).toBe(0);
    expect(easeVal(0.999, EASING_NONE)).toBe(0);
    expect(easeVal(1, EASING_NONE)).toBe(1);
    expect(easeVal(2, EASING_NONE)).toBe(1);
  });

  it('数组缓动与 cubicBezier 直接算一致', () => {
    for (const t of [0, 0.17, 0.5, 0.83, 1]) {
      expect(easeVal(t, [0.42, 0, 1, 1])).toBeCloseTo(cubicBezier(t, 0.42, 0, 1, 1), 12);
    }
  });

  it('预设下标走缓存，与 cubicBezier 直接算一致', () => {
    const idx = 3; // EASE_IN_OUT = [0.42, 0, 0.58, 1]
    const p = EASINGS[idx];
    for (const t of [0, 0.321, 0.5, 0.789, 1]) {
      expect(easeVal(t, idx)).toBeCloseTo(cubicBezier(t, p[1], p[2], p[3], p[4]), 12);
      expect(easeVal(t, idx)).toBeCloseTo(cubicBezier(t, p[1], p[2], p[3], p[4]), 12); // 第二次命中缓存
    }
  });

  it('t 越界钳制到 0..1', () => {
    const idx = 3;
    expect(easeVal(-5, idx)).toBe(easeVal(0, idx));
    expect(easeVal(5, idx)).toBe(easeVal(1, idx));
    expect(easeVal(-1, 0)).toBe(0);
    expect(easeVal(2, 0)).toBe(1);
    expect(easeVal(-1, EASING_NONE)).toBe(0);
    expect(easeVal(2, EASING_NONE)).toBe(1);
  });

  it('所有预设缓动过两端', () => {
    for (let i = 0; i < EASINGS.length; i++) {
      expect(easeVal(0, i)).toBeCloseTo(0, 12);
      expect(easeVal(1, i)).toBeCloseTo(1, 12);
    }
  });
});

describe('easeInOut', () => {
  it('端点与中点', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(1)).toBe(1);
  });

  it('单调不减且关于中点对称', () => {
    let prev = -1;
    for (let i = 0; i <= 200; i++) {
      const t = i / 200;
      const v = easeInOut(t);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = v;
      expect(v + easeInOut(1 - t)).toBeCloseTo(1, 12);
    }
  });
});

describe('varKfValue', () => {
  it('空轨返回 0', () => {
    expect(varKfValue([], 500)).toBe(0);
    expect(varKfValue(null, 500)).toBe(0);
  });

  it('t 落在轨外两侧取端点值', () => {
    const kf = [[100, 3, 0], [200, 9, 0]];
    expect(varKfValue(kf, 0)).toBe(3);
    expect(varKfValue(kf, 100)).toBe(3);
    expect(varKfValue(kf, 200)).toBe(9);
    expect(varKfValue(kf, 999)).toBe(9);
  });

  it('区间内按缓动插值（LINEAR）', () => {
    const kf = [[0, 0, 0], [1000, 10, 0]];
    expect(varKfValue(kf, 500)).toBeCloseTo(5, 12);
    expect(varKfValue(kf, 250)).toBeCloseTo(2.5, 12);
  });

  it('EASING_NONE 保持前值到下一关键帧', () => {
    const kf = [[0, 1, EASING_NONE], [10, 2, EASING_NONE]];
    expect(varKfValue(kf, 0)).toBe(1);
    expect(varKfValue(kf, 9.999)).toBe(1);
    expect(varKfValue(kf, 10)).toBe(2);
  });

  it('dur=0 段：瞬间跳到后面的值，不除零不报错', () => {
    const kf = [[0, 1, 0], [0, 9, 0], [10, 3, 0]];
    expect(varKfValue(kf, 0)).toBe(1);
    expect(varKfValue(kf, 0.001)).toBeCloseTo(8.9994, 12);
    expect(varKfValue(kf, 5)).toBeCloseTo(6, 12);
    expect(varKfValue(kf, 10)).toBe(3);
  });

  it('单帧轨永远是那个值', () => {
    const kf = [[500, 7, 3]];
    expect(varKfValue(kf, 0)).toBe(7);
    expect(varKfValue(kf, 500)).toBe(7);
    expect(varKfValue(kf, 9999)).toBe(7);
  });
});