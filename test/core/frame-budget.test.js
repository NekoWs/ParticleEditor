/* 场景渲染预算（拖动播放头时的跳帧策略）：纯计算单测。 */
import { describe, it, expect } from 'vitest';
import { MIN_SCENE_BUDGET_MS, sceneBudgetMs, overSceneBudget } from '../../src/viewport/frame-budget.js';

describe('场景预算', () => {
  it('60Hz 按下限给；更慢的刷新率按真实帧时间放宽', () => {
    expect(sceneBudgetMs(60)).toBeCloseTo(1000 / 60, 9);
    expect(MIN_SCENE_BUDGET_MS).toBeCloseTo(1000 / 60, 9);
    expect(sceneBudgetMs(30)).toBeCloseTo(1000 / 30, 9);   // 30Hz 屏幕一帧 33.3ms，预算跟着放宽
  });

  it('高刷屏不把预算压到 16.7ms 以下（避免过度跳帧）', () => {
    for (const hz of [120, 144, 240]) expect(sceneBudgetMs(hz)).toBeCloseTo(MIN_SCENE_BUDGET_MS, 9);
  });

  it('非法刷新率回退下限', () => {
    for (const bad of [0, -60, NaN, undefined, null, 'x']) {
      expect(sceneBudgetMs(bad)).toBeCloseTo(MIN_SCENE_BUDGET_MS, 9);
    }
  });

  it('超预算判定：等于预算不算超；非法耗时/预算都不跳', () => {
    expect(overSceneBudget(10, 16)).toBe(false);
    expect(overSceneBudget(16, 16)).toBe(false);
    expect(overSceneBudget(16.1, 16)).toBe(true);
    expect(overSceneBudget(NaN, 16)).toBe(false);
    expect(overSceneBudget(10, NaN)).toBe(false);      // 预算非法 → 用下限
    expect(overSceneBudget(20, 0)).toBe(true);
  });
});