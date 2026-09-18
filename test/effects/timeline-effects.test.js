// 时间轴效果块几何单测：lane 行带内的点击判定、取整与钳制——这些是「只在鼠标手感里出 bug」的地方。
import { describe, it, expect } from 'vitest';
import {
  FX_MIN_DURATION, FX_EDGE_PX,
  clampEffectStart, clampEffectDuration,
  effectLaneRect, hitEffectLane,
} from '../../src/effects/timeline-effects.js';

describe('时间轴块：钳制与取整', () => {
  it('起始：负数夹回 0，按 50ms 取整', () => {
    expect(clampEffectStart(-100)).toBe(0);
    expect(clampEffectStart(47)).toBe(50);
    expect(clampEffectStart(52)).toBe(50);
    expect(clampEffectStart(75)).toBe(100);
    expect(clampEffectStart(0)).toBe(0);
    expect(clampEffectStart(NaN)).toBe(0);
  });

  it('时长：下限 ' + FX_MIN_DURATION + 'ms，按 100ms 取整', () => {
    expect(clampEffectDuration(0)).toBe(FX_MIN_DURATION);
    expect(clampEffectDuration(199)).toBe(FX_MIN_DURATION);
    expect(clampEffectDuration(240)).toBe(200);
    expect(clampEffectDuration(250)).toBe(300);
    expect(clampEffectDuration(1234)).toBe(1200);
    expect(clampEffectDuration(NaN)).toBe(FX_MIN_DURATION);
  });
});

describe('时间轴块：lane 矩形与点击判定', () => {
  const fx = { id: 'fx1', start: 1000, duration: 2000 };   // x 100..300（pxPerMs 0.1）
  const rowY = 28, rowH = 24;

  it('矩形：x 换算用 viewStart/pxPerMs，y 是行带内缩 2px', () => {
    const r = effectLaneRect(fx, 0, 0.1, rowY, rowH);
    expect(r.x0).toBe(100);
    expect(r.x1).toBe(300);
    expect(r.y0).toBe(30);
    expect(r.y1).toBe(50);
    const r2 = effectLaneRect(fx, 500, 0.1, rowY, rowH);
    expect(r2.x0).toBe(50);
    expect(r2.x1).toBe(250);
  });

  it('块体 → move；右缘 6px 内 → stretch（边缘带是 [x1-6, x1] 闭区间）', () => {
    const at = (x, y) => hitEffectLane(fx, x, y, 0, 0.1, rowY, rowH);
    expect(at(150, 40)).toBe('move');
    expect(at(300 - FX_EDGE_PX + 1, 40)).toBe('stretch');
    expect(at(294, 40)).toBe('stretch');
    expect(at(293, 40)).toBe('move');
  });

  it('行带外（上下左右）都不算点中', () => {
    const at = (x, y) => hitEffectLane(fx, x, y, 0, 0.1, rowY, rowH);
    expect(at(150, 25)).toBeNull();   // 行上
    expect(at(150, 55)).toBeNull();   // 行下
    expect(at(99, 40)).toBeNull();
    expect(at(301, 40)).toBeNull();
    expect(at(150, 29)).toBeNull();   // 行带内缩边界
    expect(at(150, 30)).toBe('move'); // 恰好压线 → 算点中
  });

  it('坏条目不抛', () => {
    expect(hitEffectLane(null, 150, 40, 0, 0.1, rowY, rowH)).toBeNull();
    expect(hitEffectLane({ noId: true }, 150, 40, 0, 0.1, rowY, rowH)).toBeNull();
  });
});