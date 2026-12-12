// 时间轴效果块几何单测：lane 行带内的点击判定、取整与钳制——这些是「只在鼠标手感里出 bug」的地方。
// 另含标尺刻度与「拖动播放头吸附步长」的纯计算（步长随缩放变化，是 FL 式跳播的基础）。
import { describe, it, expect } from 'vitest';
import {
  FX_MIN_DURATION, FX_EDGE_PX,
  clampEffectStart, clampEffectDuration,
  dragEffectRange, effectLaneRect, hitEffectLane,
  tlNiceStep, tlSnapStepMs, snapMsToStep,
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

  it('左缘裁剪，且短块仍有可移动的中段', () => {
    expect(hitEffectLane(fx, 106, 40, 0, 0.1, rowY, rowH)).toBe('trim-start');
    expect(hitEffectLane(fx, 107, 40, 0, 0.1, rowY, rowH)).toBe('move');
    const short = { id: 'short', start: 1000, duration: 200 };
    expect(hitEffectLane(short, 11, 40, 0, 0.01, rowY, rowH)).toBe('move');
    expect(hitEffectLane(short, 11.75, 40, 0, 0.01, rowY, rowH)).toBe('stretch');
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

describe('效果区间拖动', () => {
  it('整块两端都能吸附，按住 Alt 可细调到毫秒', () => {
    expect(dragEffectRange('move', 1000, 700, 302, 0.1, [1306, 2003], false))
      .toEqual({ start: 1303, duration: 700, snapTime: 2003 });
    expect(dragEffectRange('move', 1000, 700, 302, 0.1, [1306, 2003], true))
      .toEqual({ start: 1302, duration: 700, snapTime: null });
  });

  it('裁剪时固定另一端，忽略会超过区间限制的吸附点', () => {
    expect(dragEffectRange('trim-start', 1000, 700, 499, 0.1, [1510], false))
      .toEqual({ start: 1500, duration: 200, snapTime: null });
    expect(dragEffectRange('stretch', 1000, 700, -490, 0.1, [1205], false))
      .toEqual({ start: 1000, duration: 205, snapTime: 1205 });
    expect(dragEffectRange('trim-start', 1000, 700, -1400, 0.1, [], false))
      .toEqual({ start: 0, duration: 1700, snapTime: null });
  });

  it('已存在的超短效果允许延长，但不允许继续缩短', () => {
    expect(dragEffectRange('stretch', 1000, 100, -500, 0.1, [], false).duration).toBe(100);
    expect(dragEffectRange('stretch', 1000, 100, 500, 0.1, [], false).duration).toBe(600);
  });
});

describe('标尺刻度与拖动吸附步长（纯缩放计算）', () => {
  it('刻度间隔来自固定档位，且随缩放单调变粗', () => {
    expect(tlNiceStep(1, 40)).toBe(50);          // 放大到 1px/ms：主刻度 50ms
    const zoomedIn = tlNiceStep(0.1, 40);
    const zoomedOut = tlNiceStep(0.01, 40);
    expect(zoomedOut).toBeGreaterThan(zoomedIn);
    expect(zoomedIn).toBeGreaterThanOrEqual(50);
    // 目标像素间距越大，选出的刻度越粗
    expect(tlNiceStep(0.1, 200)).toBeGreaterThanOrEqual(tlNiceStep(0.1, 40));
    expect(tlNiceStep(0, 40)).toBeGreaterThan(0);   // 非法缩放不炸
  });

  it('吸附步长 = 主刻度的 1/5，并随缩放变化（放大跳得细、缩小跳得粗）', () => {
    expect(tlSnapStepMs(0.1)).toBe(Math.round(tlNiceStep(0.1, 40) / 5));
    const fine = tlSnapStepMs(2);        // 放得很大
    const coarse = tlSnapStepMs(0.002);  // 缩得很小
    expect(fine).toBeGreaterThanOrEqual(1);
    expect(coarse).toBeGreaterThan(fine);
    expect(tlSnapStepMs(0)).toBeGreaterThanOrEqual(1);
  });

  it('snapMsToStep：四舍五入到步长整数倍（0/负数/NaN 都不炸）', () => {
    expect(snapMsToStep(1234, 100)).toBe(1200);
    expect(snapMsToStep(1250, 100)).toBe(1300);
    expect(snapMsToStep(1049, 50)).toBe(1050);
    expect(snapMsToStep(-30, 100)).toBe(-0);      // 负数也照样吸附（钳到 0 由调用方做）
    expect(snapMsToStep(NaN, 100)).toBe(0);
    expect(snapMsToStep(500, 0)).toBe(500);       // 步长非法 → 当 1ms
    expect(snapMsToStep(500, NaN)).toBe(500);
  });
});
